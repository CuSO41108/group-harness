import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { TraceSchema, type Trace } from '../core/types.js';
export function traceMarkdown(input: unknown) {
  const trace = TraceSchema.parse(input), lines = [`# Trace ${trace.trace_id}`, '', `Workspace: ${trace.workspace_id}; session: ${trace.session_id}; system: ${trace.system_id}`, ''];
  for (const event of trace.events) {
    lines.push(`## Turn ${event.turn_index} / Step ${event.step_index} — ${event.type}`, '');
    if (event.type === 'turn.start') lines.push(event.data.user_input);
    else if (event.type === 'card.render') lines.push(`**${event.data.card.terminal_state}**`, '', event.data.card.text);
    else if (event.type === 'llm.request') lines.push(`Model: ${event.data.model}`, '', ...event.data.messages.flatMap(m => [`### ${m.role}`, '', m.content, '']));
    else lines.push('```json', JSON.stringify(event.data, null, 2), '```');
    lines.push('');
  }
  return lines.join('\n') + '\n';
}
export function exportTrace(path: string, output: string) {
  const trace = TraceSchema.parse(JSON.parse(readFileSync(path, 'utf8'))), report = [traceMarkdown(trace)];
  for (const event of trace.events) if (event.type === 'mutation.apply' && event.data.operation_trace_id) {
    const linked = resolve(dirname(path), `${event.data.operation_trace_id}.json`);
    report.push('\n# Linked mutation operation\n', traceMarkdown(JSON.parse(readFileSync(linked, 'utf8')) as Trace));
  }
  mkdirSync(dirname(resolve(output)), { recursive: true }); writeFileSync(output, report.join('\n'), 'utf8'); return output;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { trace: { type: 'string' }, out: { type: 'string' } } });
  if (!values.trace) throw new Error('usage: pnpm trace:report --trace <trace.json> [--out <report.md>]');
  console.log(exportTrace(values.trace, values.out ?? `${values.trace}.md`));
}
