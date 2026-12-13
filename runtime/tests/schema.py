"""The JSON Schema subset the contract fixtures use, so the tests need no package.

Covers type (object, array, string), enum, const, pattern, minLength,
maxLength, maxItems, items, required, properties, additionalProperties: false,
not, allOf, oneOf, if/then/else and $ref to #/$defs/ in the same document;
title, description, $comment and $defs are annotations. Anything else in a schema is an error, so a
fixture that grows a keyword this doesn't know fails loudly instead of passing.
"""
import re

KNOWN = {'type', 'enum', 'const', 'pattern', 'minLength', 'maxLength', 'maxItems', 'items', 'required',
         'properties', 'additionalProperties', 'not', 'allOf', 'oneOf', 'if', 'then', 'else', '$ref',
         'title', 'description', '$comment', '$defs'}
TYPES = {'object': dict, 'array': list, 'string': str}


def errors(schema, value, path='$', root=None):
    root = schema if root is None else root
    unknown = set(schema) - KNOWN
    if unknown:
        raise ValueError(f'schema keyword(s) not supported: {sorted(unknown)}')
    found = []
    if '$ref' in schema:
        ref = schema['$ref']
        if not ref.startswith('#/$defs/'):
            raise ValueError(f'$ref not supported: {ref}')
        found += errors(root['$defs'][ref.removeprefix('#/$defs/')], value, path, root)
    if 'oneOf' in schema:
        matched = sum(not errors(sub, value, path, root) for sub in schema['oneOf'])
        if matched != 1:
            found.append(f'{path}: matches {matched} of oneOf, not 1')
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
            found += errors(schema.get('items', {}), item, f'{path}[{i}]', root)
    if isinstance(value, dict):
        for key in schema.get('required', []):
            if key not in value:
                found.append(f'{path}: {key} is required')
        properties = schema.get('properties', {})
        for key, item in value.items():
            if key in properties:
                found += errors(properties[key], item, f'{path}.{key}', root)
            elif schema.get('additionalProperties') is False:
                found.append(f'{path}: {key} is not allowed')
    if 'not' in schema and not errors(schema['not'], value, path, root):
        found.append(f'{path}: matches a schema it must not')
    for sub in schema.get('allOf', []):
        found += errors(sub, value, path, root)
    if 'if' in schema:
        branch = 'then' if not errors(schema['if'], value, path, root) else 'else'
        if branch in schema:
            found += errors(schema[branch], value, path, root)
    return found
