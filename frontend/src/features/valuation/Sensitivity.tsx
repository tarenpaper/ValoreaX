import type { ValuationResponse } from "./types";
import { formatPct, formatPrice } from "../../format";

/** Value per share across discount rates and revenue multipliers, the current rate marked. */
export default function Sensitivity({
  grid,
  rate,
}: {
  grid: NonNullable<ValuationResponse["sensitivity"]>;
  rate: number;
}) {
  const flat = grid.value_per_share
    .flat()
    .filter((v): v is number => v !== null);
  if (!flat.length) return <p className="text-xs text-on-surface-variant">Sensitivity values are unavailable because the model has no value per share.</p>;
  const min = Math.min(...flat);
  const max = Math.max(...flat);
  const baseRow = grid.discount_rates.reduce(
    (best, value, index) =>
      Math.abs(value - rate) < Math.abs(grid.discount_rates[best] - rate)
        ? index
        : best,
    0,
  );
  const baseCol = grid.revenue_multipliers.indexOf(1);
  const shade = (v: number) => {
    if (max === min) return "rgb(var(--color-primary) / 0.15)";
    const t = (v - min) / (max - min);
    return t >= 0.5
      ? `rgb(var(--color-primary) / ${0.08 + 0.4 * (t - 0.5) * 2})`
      : `rgb(var(--color-caution) / ${0.08 + 0.4 * (0.5 - t) * 2})`;
  };

  return (
    <div>
      <span className="mb-1 block text-xs font-medium text-on-surface-variant">
        Value per share (USD)
      </span>
      <p className="mb-3 text-xs leading-relaxed text-on-surface-variant">Columns scale drug sales; rows change the discount rate. The outlined cell is the closest rate to your current model with unchanged sales.</p>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Valuation sensitivity table">
        <table className="w-full min-w-[320px] border-collapse text-xs">
          <thead>
            <tr className="text-on-surface-variant">
              <th scope="col" className="bg-surface-container p-2 text-left font-sans text-[11px] font-normal">Rate / sales</th>
              {grid.revenue_multipliers.map((multiplier, column) => (
                <th
                  key={multiplier}
                  className={`bg-surface-container p-2 font-normal ${column === baseCol ? "text-primary" : ""}`}
                >
                  {multiplier.toFixed(1)}×
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.value_per_share.map((row, i) => (
              <tr key={grid.discount_rates[i]}>
                <th scope="row"
                  className={`bg-surface-container p-2 font-normal text-on-surface-variant ${i === baseRow ? "text-primary" : ""}`}
                >
                  {formatPct(grid.discount_rates[i], 1)}
                </th>
                {row.map((cell, j) => (
                  <td
                    key={grid.revenue_multipliers[j]}
                    className={`p-2 text-center text-on-surface ${
                      i === baseRow && j === baseCol
                        ? "font-bold text-primary ring-1 ring-inset ring-primary"
                        : ""
                    }`}
                    style={{
                      backgroundColor:
                        cell === null ? "transparent" : shade(cell),
                    }}
                  >
                    {cell === null ? "—" : formatPrice(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
