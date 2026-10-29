"""Structured-output schema pieces shared by every Gemini task.

Each task's prompt, response schema and validator live together in its own service; these
are the building blocks they share, so that every cited point has the same shape.
"""

STRING = {'type': 'string'}
CITED = {'evidence_id': STRING, 'quote': STRING}

_POINT = {'type': 'object', 'properties': {'text': STRING,
          'evidence_ids': {'type': 'array', 'items': STRING}},
          'required': ['text', 'evidence_ids']}


def summary_schema(fields, extra_properties=None):
    """Structured-output schema: a summary, cited point lists, and string limitations."""
    properties = {'summary': STRING,
                  **(extra_properties or {}),
                  **{name: {'type': 'array', 'items': _POINT} for name in fields},
                  'limitations': {'type': 'array', 'items': STRING}}
    return {'type': 'object', 'properties': properties, 'required': list(properties)}


def items(properties, required):
    return {'type': 'array', 'items': {'type': 'object', 'properties': properties, 'required': required}}
