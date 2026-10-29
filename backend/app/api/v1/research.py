"""Account-scoped Gemini research, cached for five minutes per evidence snapshot."""
from threading import RLock

from flask import Blueprint, current_app, jsonify

from app.api.schemas import ResearchRequestSchema
from app.api.v1.helpers import cached_generation, get_company_or_404, get_json_body
from app.extensions import db
from app.services.llm_clinical import (
    CLINICAL_PROMPT_VERSION,
    clinical_evidence_for,
    generate_clinical_research,
)
from app.services.llm_research import PROMPT_VERSION, evidence_for, generate_research

bp = Blueprint('research', __name__)
_lock = RLock()


@bp.post('/companies/<identifier>/research')
def research(identifier):
    company = get_company_or_404(identifier)
    if not current_app.config.get('GEMINI_API_KEY'):
        return jsonify({'status': 'needs_setup', 'message': 'Gemini research is ready to connect.'})
    args = ResearchRequestSchema().load(get_json_body())
    scope, question = args.pop('scope'), args.pop('question')
    evidence = (clinical_evidence_for(db.session, company) if scope == 'clinical'
                else evidence_for(db.session, company, **args))
    generate, version = ((generate_clinical_research, CLINICAL_PROMPT_VERSION) if scope == 'clinical'
                         else (generate_research, PROMPT_VERSION))
    config = current_app.config
    with _lock:
        result = cached_generation(
            'gemini_research', company, scope, version, evidence, question,
            lambda: generate(config, evidence, question) if question else generate(config, evidence))
    return jsonify({**result, 'ticker': company.ticker})
