import { describe, it, expect } from 'vitest';
import { computeCustomerStats, filterReassignCandidates } from './booking-reassign';

describe('computeCustomerStats', () => {
  it('施術履歴がなければ来店回数は手動調整分だけ', () => {
    expect(computeCustomerStats([], 2)).toEqual({ visit_count: 2, lifetime_value: 0, last_visit_on: null, avg_cycle_days: null });
  });

  it('1件なら平均周期なし', () => {
    expect(computeCustomerStats([{ performed_on: '2026-11-27', amount: 5500 }], 0)).toEqual({
      visit_count: 1, lifetime_value: 5500, last_visit_on: '2026-11-27', avg_cycle_days: null,
    });
  });

  it('お母さんのカルテから娘さんの1件を抜いたあとの数字（阪本さんの例）', () => {
    const remaining = [
      { performed_on: '2026-07-16', amount: 12500 },
      { performed_on: '2026-10-02', amount: 10500 },
      { performed_on: '2026-12-02', amount: 9450 },
    ];
    // 7/16→12/2 は 139日、間隔2回で平均 70日
    expect(computeCustomerStats(remaining, 0)).toEqual({
      visit_count: 3, lifetime_value: 32450, last_visit_on: '2026-12-02', avg_cycle_days: 70,
    });
  });

  it('並び順に関係なく計算し、手動調整分を足す', () => {
    const s = computeCustomerStats(
      [{ performed_on: '2026-10-01', amount: 1000 }, { performed_on: '2026-09-01', amount: null }],
      3,
    );
    expect(s).toEqual({ visit_count: 5, lifetime_value: 1000, last_visit_on: '2026-10-01', avg_cycle_days: 30 });
  });
});

describe('filterReassignCandidates', () => {
  const customers = [
    { id: 'mom', name: '阪本 和歌子', furigana: 'サカモト ワカコ', phone: '07036195273' },
    { id: 'miu', name: '阪本 美羽', furigana: 'サカモト ミウ', phone: '080-6376-9653' },
    { id: 'other', name: '坂本 恵子', furigana: 'サカモト　ケイコ', phone: null },
  ];

  it('いまつながっているお客様は候補から外す', () => {
    expect(filterReassignCandidates(customers, '', 'mom').map((c) => c.id)).toEqual(['miu', 'other']);
  });

  it('空白の有無に関係なくお名前で見つかる', () => {
    expect(filterReassignCandidates(customers, '阪本美羽', 'mom').map((c) => c.id)).toEqual(['miu']);
    expect(filterReassignCandidates(customers, '阪本　美羽', 'mom').map((c) => c.id)).toEqual(['miu']);
  });

  it('ひらがなのフリガナでも見つかる', () => {
    expect(filterReassignCandidates(customers, 'さかもと', 'mom').map((c) => c.id)).toEqual(['miu', 'other']);
  });

  it('電話番号（ハイフンなし・一部）でも見つかる', () => {
    expect(filterReassignCandidates(customers, '0806376', 'mom').map((c) => c.id)).toEqual(['miu']);
  });
});
