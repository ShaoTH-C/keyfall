import { compareSummaries, readSummary } from './summary.ts';

const [a, b] = process.argv.slice(2);
if (!a || !b) {
  process.stderr.write('usage: node tools/marks-eval/compare.ts <run A> <run B>\n');
  process.exitCode = 2;
} else process.stdout.write(compareSummaries(readSummary(a), readSummary(b), [a, b]) + '\n');
