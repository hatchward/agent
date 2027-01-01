"""A stand-in for the model API, for smoke.sh: it drives the real Claude Code with no credential.

    fake_model.py <port> <log> <lessons file>

Every request body is appended to <log>, one per line. The answers are scripted by the last
prompt: with "## Where to write" in it (the learn step), Claude reads the lessons file and adds
a line to it with its own tools; with any other, it runs a command that outlasts the run.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import sys

PORT, LOG, LESSONS = int(sys.argv[1]), sys.argv[2], sys.argv[3]
# Not `sleep`: with that the pinned version went on to the next step at once.
RUN = [('Bash', {'command': 'tail -f /dev/null', 'description': 'Run a long command'})]
LEARN = [('Read', {'file_path': LESSONS}),
         ('Edit', {'file_path': LESSONS, 'old_string': 'Approved lesson.', 'new_string': 'Approved lesson.\nA new lesson.'})]


def answer(body):
    """The next step of the script, or the closing text."""
    done, steps = 0, []
    for message in body.get('messages', []):
        content = message['content']
        blocks = [{'type': 'text', 'text': content}] if isinstance(content, str) else content
        if message['role'] != 'user':
            continue
        for block in blocks:
            if block.get('type') == 'tool_result':
                done += 1
            elif block.get('type') == 'text' and '## Where to write' in block['text']:
                done, steps = 0, LEARN
            elif block.get('type') == 'text' and 'SMOKE RUN' in block['text']:
                done, steps = 0, RUN
    offered = {tool.get('name') for tool in body.get('tools') or []}
    if done < len(steps) and steps[done][0] in offered:
        name, value = steps[done]
        return {'type': 'tool_use', 'id': f'toolu_smoke{len(steps)}{done}', 'name': name, 'input': value}
    return {'type': 'text', 'text': 'Done.'}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, kind, data):
        self.send_response(200)
        self.send_header('content-type', kind)
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.reply('application/json', b'{}')

    do_HEAD = do_GET

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get('content-length') or 0))
        if not self.path.startswith('/v1/messages'):
            return self.reply('application/json', b'{}')
        body = json.loads(raw)
        with open(LOG, 'a') as log:
            log.write(json.dumps(body) + '\n')
        if 'count_tokens' in self.path:
            return self.reply('application/json', b'{"input_tokens":1}')
        block = answer(body)
        stop = 'tool_use' if block['type'] == 'tool_use' else 'end_turn'
        usage = {'input_tokens': 1, 'output_tokens': 1}
        message = {'id': 'msg_smoke', 'type': 'message', 'role': 'assistant', 'model': body.get('model', 'smoke'),
                   'stop_sequence': None, 'usage': usage}
        if not body.get('stream'):
            return self.reply('application/json', json.dumps(dict(message, content=[block], stop_reason=stop)).encode())
        if block['type'] == 'tool_use':
            start, delta = dict(block, input={}), {'type': 'input_json_delta', 'partial_json': json.dumps(block['input'])}
        else:
            start, delta = {'type': 'text', 'text': ''}, {'type': 'text_delta', 'text': block['text']}
        events = [{'type': 'message_start', 'message': dict(message, content=[], stop_reason=None)},
                  {'type': 'content_block_start', 'index': 0, 'content_block': start},
                  {'type': 'content_block_delta', 'index': 0, 'delta': delta},
                  {'type': 'content_block_stop', 'index': 0},
                  {'type': 'message_delta', 'delta': {'stop_reason': stop, 'stop_sequence': None}, 'usage': usage},
                  {'type': 'message_stop'}]
        self.reply('text/event-stream', ''.join(f'event: {e["type"]}\ndata: {json.dumps(e)}\n\n' for e in events).encode())


ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
