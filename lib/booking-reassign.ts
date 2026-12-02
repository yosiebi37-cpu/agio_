// 予約を別のお客様（カルテ）につなぎ直す。
// 例：お母さんのLINEから娘さんの予約が入り、娘さんの来店がお母さんのカルテに記録されてしまったとき、
// その予約と、予約から作られた施術履歴・写真・物販を娘さんのカルテに移す。

import { normalizeKana, normalizeName, normalizePhone } from './customer-match';

export interface TreatmentForStats {
  performed_on: string; // 'YYYY-MM-DD'
  amount: number | null;
}

export interface CustomerStats {
  visit_count: number;
  lifetime_value: number;
  last_visit_on: string | null;
  avg_cycle_days: number | null;
}

const dayNumber = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86400000);

/**
 * 施術履歴から来店回数・累計売上・最終来店・平均周期を計算する。
 * Supabase の recalc_customer_stats トリガーと同じ計算（来店回数は手動調整分を足す）。
 */
export function computeCustomerStats(records: TreatmentForStats[], visitCountOffset: number | null | undefined): CustomerStats {
  const count = records.length;
  const lifetime = records.reduce((s, r) => s + (r.amount ?? 0), 0);
  if (count === 0) {
    return { visit_count: visitCountOffset ?? 0, lifetime_value: 0, last_visit_on: null, avg_cycle_days: null };
  }
  const dates = records.map((r) => r.performed_on).sort();
  const first = dates[0];
  const last = dates[dates.length - 1];
  return {
    visit_count: (visitCountOffset ?? 0) + count,
    lifetime_value: lifetime,
    last_visit_on: last,
    avg_cycle_days: count > 1 ? Math.round((dayNumber(last) - dayNumber(first)) / (count - 1)) : null,
  };
}

export interface ReassignCandidate {
  id: string;
  name: string;
  furigana?: string | null;
  phone?: string | null;
  line_user_id?: string | null;
  visit_count?: number | null;
}

/** お名前・フリガナ・電話番号のどれかで、つなぎ直し先のお客様を絞り込む */
export function filterReassignCandidates<T extends ReassignCandidate>(customers: T[], query: string, excludeId: string | null): T[] {
  const q = query.trim();
  const list = customers.filter((c) => c.id !== excludeId);
  if (!q) return list;
  const qName = normalizeName(q);
  const qKana = normalizeKana(q);
  const qPhone = normalizePhone(q);
  return list.filter((c) => {
    if (qName && normalizeName(c.name).includes(qName)) return true;
    if (qKana && c.furigana && normalizeKana(c.furigana).includes(qKana)) return true;
    if (qPhone.length >= 3 && c.phone && normalizePhone(c.phone).includes(qPhone)) return true;
    return false;
  });
}
