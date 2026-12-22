import { describe, expect, it } from 'vitest';
import { createSseParser, type SseMessage } from './sse.ts';

function parse(chunks: string[]): SseMessage[] {
  const out: SseMessage[] = [];
  const parser = createSseParser((m) => out.push(m));
  for (const c of chunks) parser.push(c);
  return out;
}

describe('createSseParser', () => {
  const wire = 'event: plan\ndata: {"a":1}\n\nevent: end\ndata: {"ms":5}\n\n';
  const expected = [
    { event: 'plan', data: '{"a":1}' },
    { event: 'end', data: '{"ms":5}' },
  ];

  it('parses consecutive messages', () => {
    expect(parse([wire])).toEqual(expected);
  });

  it('is indifferent to where the chunks split', () => {
    expect(parse([...wire])).toEqual(expected);
    expect(parse([...wire.replaceAll('\n', '\r\n')])).toEqual(expected);
  });

  it('joins multi-line data, skips comments and defaults the event name', () => {
    expect(parse([': ping\ndata: a\ndata:b\n\n'])).toEqual([{ event: 'message', data: 'a\nb' }]);
  });

  it('does not emit a message that was never terminated', () => {
    expect(parse(['event: final\ndata: {}\n'])).toEqual([]);
  });
});
