"""Which us-gaap and dei tags each normalized concept is read from.

Kept apart from the normalizer so adding a filer's tag is a data change, not a code change.
"""
from __future__ import annotations

# Normalized concept -> ordered list of (taxonomy, xbrl_concept) candidates.
# Earlier candidates win when present.
CONCEPT_MAP: dict[str, list[tuple[str, str]]] = {
    "revenue": [
        ("us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"),
        ("us-gaap", "Revenues"),
        ("us-gaap", "RevenueFromContractWithCustomerIncludingAssessedTax"),
        ("us-gaap", "SalesRevenueNet"),
    ],
    "operating_income": [("us-gaap", "OperatingIncomeLoss")],
    # Fallback components to derive operating income when it isn't tagged directly.
    "gross_profit": [("us-gaap", "GrossProfit")],
    # Prefer consolidated earnings (including NCI); retain the chosen tag so the
    # income bridge can identify parent-attributable earnings when that is all we have.
    "net_income": [("us-gaap", "ProfitLoss"), ("us-gaap", "NetIncomeLoss")],
    "operating_expenses": [("us-gaap", "OperatingExpenses")],
    "costs_and_expenses": [("us-gaap", "CostsAndExpenses")],
    "cash": [
        ("us-gaap", "CashAndCashEquivalentsAtCarryingValue"),
        ("us-gaap", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
    ],
    "depreciation_amortization": [
        ("us-gaap", "DepreciationDepletionAndAmortization"),
        ("us-gaap", "DepreciationAmortizationAndAccretionNet"),
        ("us-gaap", "DepreciationAndAmortization"),
    ],
    "income_tax_expense": [("us-gaap", "IncomeTaxExpenseBenefit")],
    # Debt tags differ in what they include, so total debt is built from their definitions
    # (see the derivation below). Noncurrent only: Charles River and Cigna tag their notes as
    # LongTermDebtAndCapitalLeaseObligations, which also carries finance leases.
    "debt_noncurrent": [
        ("us-gaap", "LongTermDebtNoncurrent"),
        ("us-gaap", "LongTermDebtAndCapitalLeaseObligations"),
    ],
    # LongTermDebt includes current maturities by definition (Thermo Fisher's $39.2B does).
    "debt_long_term_total": [("us-gaap", "LongTermDebt")],
    # Current maturities only, then DebtCurrent, which may also hold short-term borrowings.
    "debt_current": [
        ("us-gaap", "LongTermDebtCurrent"),
        ("us-gaap", "LongTermDebtAndCapitalLeaseObligationsCurrent"),
        ("us-gaap", "DebtCurrent"),
    ],
    # Borrowings that are not maturities of long-term debt.
    "short_term_borrowings": [("us-gaap", "ShortTermBorrowings")],
    "shares_outstanding": [
        ("dei", "EntityCommonStockSharesOutstanding"),
        ("us-gaap", "CommonStockSharesOutstanding"),
    ],
    # --- Biotech cash economics (see app/services/biotech_profile.py) -----------
    "operating_cash_flow": [
        ("us-gaap", "NetCashProvidedByUsedInOperatingActivities"),
        ("us-gaap", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"),
    ],
    # Eli Lilly files total capex under the "Other" PP&E tag, so it is a real fallback.
    # When a filer reports both, the total tag wins per year (see _pick_concept).
    "capex": [
        ("us-gaap", "PaymentsToAcquirePropertyPlantAndEquipment"),
        ("us-gaap", "PaymentsToAcquireOtherPropertyPlantAndEquipment"),
        ("us-gaap", "PaymentsToAcquireProductiveAssets"),
    ],
    # Debt/marketable securities only. `LongTermInvestments` is deliberately absent: it
    # includes equity stakes that are not liquid. Combined cash-plus-investments totals
    # are also absent, since adding them to cash would double count.
    "marketable_securities_current": [
        ("us-gaap", "MarketableSecuritiesCurrent"),
        ("us-gaap", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
        ("us-gaap", "ShortTermInvestments"),
    ],
    "marketable_securities_noncurrent": [
        ("us-gaap", "MarketableSecuritiesNoncurrent"),
        ("us-gaap", "AvailableForSaleSecuritiesDebtSecuritiesNoncurrent"),
    ],
    # The acquired-IPR&D-excluding tag goes first: it is what filers switched to (Vertex
    # from 2020), and it keeps lumpy in-licensing charges out of R&D intensity.
    "research_development": [
        ("us-gaap", "ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost"),
        ("us-gaap", "ResearchAndDevelopmentExpense"),
    ],
    "sga": [
        ("us-gaap", "SellingGeneralAndAdministrativeExpense"),
        ("us-gaap", "GeneralAndAdministrativeExpense"),
    ],
    # --- rNPV cost structure (see app/valuation/rnpv.py) --------------------------
    "cost_of_revenue": [
        ("us-gaap", "CostOfGoodsAndServicesSold"),
        ("us-gaap", "CostOfRevenue"),
        ("us-gaap", "CostOfGoodsSold"),
    ],
    "interest_expense": [("us-gaap", "InterestExpense"), ("us-gaap", "InterestAndDebtExpense"),
                         ("us-gaap", "InterestExpenseNonoperating")],
    # US-GAAP CFO includes cash interest; exclude capitalized interest to avoid adding
    # it back while capex also includes it. Investment income is removed before adding cash.
    "interest_paid": [("us-gaap", "InterestPaidNet")],
    "interest_income": [("us-gaap", "InvestmentIncomeInterest")],
    # Consolidated pretax income only. The Domestic and Foreign variants are partial and
    # deliberately excluded, since they would understate the effective tax base.
    "pretax_income": [
        ("us-gaap", "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest"),
        ("us-gaap", "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"),
    ],
    # --- Managed care residual income (see app/valuation/residual_income.py) -------
    # Common equity, parent-only first. UnitedHealth tags only the total including
    # noncontrolling interests, so that is a fallback and is paired with `net_income`
    # (ProfitLoss, which also includes them) rather than with income to common.
    "common_equity": [
        ("us-gaap", "StockholdersEquity"),
        ("us-gaap", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
    ],
    "net_income_common": [("us-gaap", "NetIncomeLoss"), ("us-gaap", "ProfitLoss")],
    # Medical loss ratio inputs. Centene tags no premium line and Molina no medical cost
    # line, so the ratio is unavailable for them rather than estimated.
    "premiums": [("us-gaap", "PremiumsEarnedNet")],
    "medical_costs": [("us-gaap", "PolicyholderBenefitsAndClaimsIncurredNet")],
    # --- Contract research backlog (see app/valuation/backlog.py) -----------------
    # Signed work not yet recognised. For CROs it runs to about two years of revenue.
    "remaining_performance_obligation": [("us-gaap", "RevenueRemainingPerformanceObligation")],
}
