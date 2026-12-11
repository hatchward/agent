"""The JSON Schema subset the contract fixtures use, so the tests need no package.

Covers type (object, array, string), enum, const, pattern, minLength,
maxLength, maxItems, items, required, properties, additionalProperties: false,
not, allOf and if/then/else. Anything else in a schema is an error, so a
fixture that grows a keyword this doesn't know fails loudly instead of passing.
"""
import re

KNOWN = {'type', 'enum', 'const', 'pattern', 'minLength', 'maxLength', 'maxItems', 'items', 'required',
         'properties', 'additionalProperties', 'not', 'allOf', 'if', 'then', 'else', '$comment'}
TYPES = {'object': dict, 'array': list, 'string': str}


def errors(schema, value, path='$'):
    unknown = set(schema) - KNOWN
    if unknown:
        raise ValueError(f'schema keyword(s) not supported: {sorted(unknown)}')
    found = []
    if 'type' in schema and not isinstance(value, TYPES[schema['type']]):
        return [f'{path}: not a {schema["type"]}']
    if 'enum' in schema and value not in schema['enum']:
        found.append(f'{path}: {value!r} not in {schema["enum"]}')
    if 'const' in schema and value != schema['const']:
        found.append(f'{path}: {value!r} is not {schema["const"]!r}')
    if isinstance(value, str):
        if 'pattern' in schema and not re.search(schema['pattern'], value):
            found.append(f'{path}: {value!r} does not match')
        if len(value) < schema.get('minLength', 0) or len(value) > schema.get('maxLength', len(value)):
            found.append(f'{path}: length {len(value)}')
    if isinstance(value, list):
        if len(value) > schema.get('maxItems', len(value)):
            found.append(f'{path}: {len(value)} items')
        for i, item in enumerate(value):
            found += errors(schema.get('items', {}), item, f'{path}[{i}]')
    if isinstance(value, dict):
        for key in schema.get('required', []):
            if key not in value:
                found.append(f'{path}: {key} is required')
        properties = schema.get('properties', {})
        for key, item in value.items():
            if key in properties:
                found += errors(properties[key], item, f'{path}.{key}')
            elif schema.get('additionalProperties') is False:
                found.append(f'{path}: {key} is not allowed')
    if 'not' in schema and not errors(schema['not'], value, path):
        found.append(f'{path}: matches a schema it must not')
    for sub in schema.get('allOf', []):
        found += errors(sub, value, path)
    if 'if' in schema:
        branch = 'then' if not errors(schema['if'], value, path) else 'else'
        if branch in schema:
            found += errors(schema[branch], value, path)
    return found
