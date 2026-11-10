import { describe, expect, test } from 'bun:test';
import { parseMaidata } from '../src/chart';

/** A 宴会場 package: one section, and it is `inote_7` — the case that used to read as "no charts". */
const UTAGE = `&title=[蔵]In Chaos
&wholebpm=140
&first=0
&artist=Hiro
&des=
&genre=宴会場
&lv_7=14+?
&inote_7=
(140){1},
{8}1,2,3,4,
{4}5/6,7-2[4:1],,
`;

describe('maidata difficulty sections', () => {
  test('an utage-only package parses as one Utage difficulty', () => {
    const set = parseMaidata(UTAGE);
    expect(set.difficulties.length).toBe(1);
    const [d] = set.difficulties;
    expect(d!.index).toBe(7);
    expect(d!.label).toBe('Utage');
    /* the engine drops `lv_7`, so the level has to come from our own scan */
    expect(d!.level).toBe('14+?');
    expect(d!.notes.length).toBeGreaterThan(0);
  });

  test('mixed packages keep every section, in ascending order', () => {
    const set = parseMaidata(`${UTAGE}&lv_4=9+
&inote_4=
(140){4}1,2,3,4,
`);
    expect(set.difficulties.map((d) => d.index)).toEqual([4, 7]);
    expect(set.difficulties.map((d) => d.label)).toEqual(['Expert', 'Utage']);
    expect(set.difficulties[0]!.level).toBe('9+');
  });

  test('a file with no section marker still falls back to a single Master chart', () => {
    /* the chord above closes the 7 section, so leave it out here */
    const legacy = '&title=Legacy\n&wholebpm=120\n(120){4}1,2,3,4,';
    const set = parseMaidata(legacy);
    expect(set.difficulties.map((d) => d.index)).toEqual([4]);
  });
});
