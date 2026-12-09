import { describe, it } from 'node:test';
import { expect } from '../../../scripts/test/expect.ts';
import { checkHeldOut } from '../src/held-out.ts';

const corpus = [
  { id: 'west', images: new Map([['a.jpg', 'h1'], ['b.jpg', 'h2']]) },
  { id: 'east', images: new Map([['c.jpg', 'h3']]) },
];

const codes = (findings: readonly { code: string }[]) => findings.map(f => f.code);

describe('the held-out list', () => {
  it('accepts entries that name images of corpus archives', () => {
    expect(checkHeldOut('west/a.jpg\neast/c.jpg\n', corpus)).toEqual([]);
  });

  it('refuses an entry whose archive id is not in the corpus', () => {
    const findings = checkHeldOut('west/a.jpg\nnorth/a.jpg\n', corpus);
    expect(codes(findings)).toEqual(['held-out/image']);
    expect(findings[0].message).toContain('line 2');
    expect(findings[0].message).toContain('north');
  });

  it('refuses an entry whose filename is not an image of that archive', () => {
    const findings = checkHeldOut('east/a.jpg\n', corpus);
    expect(codes(findings)).toEqual(['held-out/image']);
    expect(findings[0].message).toContain('a.jpg');
  });

  it('refuses a blank line and a line with no filename', () => {
    expect(codes(checkHeldOut('west/a.jpg\n\nwest\n', corpus))).toEqual([
      'held-out/image',
      'held-out/image',
    ]);
  });
});
