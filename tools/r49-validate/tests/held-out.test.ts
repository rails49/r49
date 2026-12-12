import { describe, it } from 'node:test';
import { expect } from '../../../scripts/test/expect.ts';
import { checkHeldOut } from '../src/held-out.ts';

const corpus = [
  { id: 'west', hashes: new Map([['a.jpg', 'h1'], ['b.jpg', 'h2']]) },
  { id: 'east', hashes: new Map([['c.jpg', 'h3']]) },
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

  describe('against the list before the change', () => {
    const before = 'west/a.jpg\neast/c.jpg\n';
    const withoutA = [{ id: 'west', hashes: new Map([['b.jpg', 'h2']]) }, corpus[1]];

    it('accepts a removed image whose line goes in the same change', () => {
      expect(checkHeldOut('east/c.jpg\n', withoutA, before)).toEqual([]);
    });

    it('refuses a removed image whose line stays', () => {
      expect(codes(checkHeldOut(before, withoutA, before))).toEqual(['held-out/image']);
    });

    it('refuses a removed line whose image stays', () => {
      const findings = checkHeldOut('east/c.jpg\n', corpus, before);
      expect(codes(findings)).toEqual(['held-out/removed']);
      expect(findings[0].message).toContain('west/a.jpg');
    });
  });
});
