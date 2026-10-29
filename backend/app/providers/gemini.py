"""Server-only Gemini generateContent adapter; no tools or external browsing.

The adapter knows the transport only: each task's prompt, response schema and validator
live in the service that owns the task, which passes them to `generate`.
"""
import json
import re

import requests

from app.providers.base import ProviderError

# finishReason values meaning a safety/policy filter stopped the answer, not a fault.
BLOCKED_FINISH_REASONS = {'SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII',
                          'RECITATION', 'IMAGE_SAFETY'}


def _answer_text(body):
    """Extract the answer from a generateContent body, or raise a specific ProviderError.

    Kept outside the network try/except so a blocked, empty or truncated response is
    never reported as a transport failure.
    """
    if not isinstance(body, dict):
        raise ProviderError('Gemini returned an unreadable response. Please retry.')
    blocked = (body.get('promptFeedback') or {}).get('blockReason')
    if blocked:
        raise ProviderError(f'Gemini blocked this request ({blocked}). '
                            'Adjust the question or evidence and retry.')
    candidates = body.get('candidates')
    if not isinstance(candidates, list) or not candidates:
        raise ProviderError('Gemini returned no analysis for this request. Please retry.')
    candidate = candidates[0] if isinstance(candidates[0], dict) else {}
    reason = candidate.get('finishReason')
    if reason in BLOCKED_FINISH_REASONS:
        raise ProviderError(f'Gemini stopped this analysis for policy reasons ({reason}). '
                            'Adjust the question or evidence and retry.')
    if reason == 'MAX_TOKENS':
        raise ProviderError('Gemini ran out of output space before finishing. Please retry.')
    if reason != 'STOP':
        raise ProviderError('Gemini did not complete this analysis. Please retry.')
    parts = (candidate.get('content') or {}).get('parts') or []
    # Drop Gemini's internal reasoning parts; only the answer text reaches the client.
    return ''.join(p.get('text', '') for p in parts if isinstance(p, dict) and not p.get('thought'))


def generate(config, prompt, schema, validator, evidence, question="", max_output_tokens=8192,
             read_timeout=60):
    """Run one structured-output request and return `validator(answer_text, evidence)`."""
    key = config.get('GEMINI_API_KEY', '').strip()
    model = config.get('GEMINI_MODEL', 'gemini-3.6-flash')
    if not key:
        raise ProviderError('Gemini is not configured. Add GEMINI_API_KEY to the backend environment.')
    if not re.fullmatch(r'gemini-[a-zA-Z0-9.-]+', model):
        raise ProviderError('GEMINI_MODEL must be a Gemini model identifier.')
    try:
        response = requests.post(
            f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
            headers={'x-goog-api-key': key, 'Content-Type': 'application/json'},
            json={'systemInstruction': {'parts': [{'text': prompt}]},
                  'contents': [{'role': 'user', 'parts': [{'text': json.dumps({'evidence': evidence, 'question': question})}]}],
                  'generationConfig': {'responseMimeType': 'application/json',
                                       'responseJsonSchema': schema,
                                       'maxOutputTokens': max_output_tokens}},
            timeout=(10, read_timeout))
    except requests.RequestException as exc:
        raise ProviderError('Gemini is temporarily unavailable. Please retry.') from exc
    if response.status_code == 429:
        raise ProviderError('Gemini quota or rate limit reached. Please try again later.')
    if response.status_code in (400, 401, 403, 404):
        raise ProviderError('Gemini rejected the request. Check the backend API key and model access.')
    if response.status_code >= 500:
        raise ProviderError('Gemini is temporarily unavailable. Please retry.')
    if response.status_code != 200:
        raise ProviderError(f'Gemini returned an unexpected response (HTTP {response.status_code}).')
    try:
        body = response.json()
    except ValueError as exc:
        raise ProviderError('Gemini returned an unreadable response. Please retry.') from exc
    return validator(_answer_text(body), evidence)
