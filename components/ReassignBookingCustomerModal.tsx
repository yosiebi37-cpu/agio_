'use client';

import { useEffect, useMemo, useState } from 'react';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { formatDateSlash } from '@/lib/format';
import { computeCustomerStats, filterReassignCandidates, type TreatmentForStats } from '@/lib/booking-reassign';
import type { BookingWithStaff } from '@/lib/types';

interface Candidate {
  id: string;
  name: string;
  furigana: string | null;
  phone: string | null;
  line_user_id: string | null;
  visit_count: number | null;
  last_visit_on: string | null;
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** つなぎ直しが終わったとき（予約の編集画面も閉じて、画面を更新する） */
  onDone: () => void;
  booking: BookingWithStaff;
  /** いまつながっているお客様の名前（表示用） */
  currentCustomerName: string | null;
  currentCustomerHasLine: boolean;
}

/**
 * 予約を別のお客様のカルテにつなぎ直す。
 * 家族の携帯（LINE）から予約が入り、来店記録が家族のカルテに入ってしまったときに使う。
 * 予約・その予約から作られた施術履歴・写真・物販を新しいお客様に移し、両方のカルテの来店回数・累計売上を数え直す。
 * 予約の日時・メニュー・金額・担当・Squareの連携・業務委託の報酬は変わらない。
 */
export default function ReassignBookingCustomerModal({ open, onClose, onDone, booking, currentCustomerName, currentCustomerHasLine }: Props) {
  const [customers, setCustomers] = useState<Candidate[]>([]);
  const [query, setQuery] = useState(booking.customer_name);
  const [selectedId, setSelectedId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    getBrowserSupabase()
      .from('customers')
      .select('id,name,furigana,phone,line_user_id,visit_count,last_visit_on')
      .order('name')
      .then(({ data, error: loadError }) => {
        if (loadError) setError(loadError.message);
        setCustomers((data ?? []) as Candidate[]);
        setLoading(false);
      });
  }, [open]);

  const matches = useMemo(
    () => filterReassignCandidates(customers, query, booking.customer_id).slice(0, 30),
    [customers, query, booking.customer_id],
  );

  if (!open) return null;

  const selected = customers.find((c) => c.id === selectedId) ?? null;
  const loseLine = !!selected && currentCustomerHasLine && !selected.line_user_id;

  const reassign = async () => {
    if (!selected) return;
    const ok = window.confirm(
      `${formatDateSlash(booking.booking_date)} の予約を「${selected.name} 様」のカルテにつなぎ直します。\n\n` +
        `この予約の施術履歴・写真・物販も「${selected.name} 様」に移り、` +
        `${currentCustomerName ? `「${currentCustomerName} 様」` : '元のカルテ'}の来店回数・累計売上からは外れます。\n` +
        '予約の日時・メニュー・金額・担当・売上は変わりません。\nよろしいですか？',
    );
    if (!ok) return;
    setSaving(true);
    setError(null);
    try {
      const sb = getBrowserSupabase();
      const oldId = booking.customer_id;

      // ① 予約のつながり先とお名前を変える
      const { error: bookingError } = await sb
        .from('bookings')
        .update({ customer_id: selected.id, customer_name: selected.name })
        .eq('id', booking.id);
      if (bookingError) throw new Error(`予約のつなぎ直しに失敗しました：${bookingError.message}`);

      // ② この予約から作られた施術履歴を移す
      const { data: treatments, error: tSelectError } = await sb
        .from('treatment_records')
        .select('id')
        .eq('booking_id', booking.id);
      if (tSelectError) throw new Error(tSelectError.message);
      const treatmentIds = (treatments ?? []).map((t) => t.id as string);
      if (treatmentIds.length) {
        const { error: tError } = await sb.from('treatment_records').update({ customer_id: selected.id }).in('id', treatmentIds);
        if (tError) throw new Error(`施術履歴の移動に失敗しました：${tError.message}`);
        // ③ その施術履歴についている写真も移す
        const { error: pError } = await sb.from('karte_photos').update({ customer_id: selected.id }).in('treatment_record_id', treatmentIds);
        if (pError) throw new Error(`写真の移動に失敗しました：${pError.message}`);
      }

      // ④ この予約でつけた物販も移す
      const { error: rError } = await sb.from('retail_sales').update({ customer_id: selected.id }).eq('booking_id', booking.id);
      if (rError) throw new Error(`物販の移動に失敗しました：${rError.message}`);

      // ⑤ 両方のカルテの来店回数・累計売上・最終来店・平均周期を数え直す
      for (const id of [oldId, selected.id]) {
        if (!id) continue;
        const [{ data: recs }, { data: cust }] = await Promise.all([
          sb.from('treatment_records').select('performed_on,amount').eq('customer_id', id),
          sb.from('customers').select('visit_count_offset').eq('id', id).maybeSingle(),
        ]);
        const stats = computeCustomerStats((recs ?? []) as TreatmentForStats[], (cust?.visit_count_offset as number | null | undefined) ?? 0);
        const { error: sError } = await sb.from('customers').update(stats).eq('id', id);
        if (sError) throw new Error(`来店回数の数え直しに失敗しました：${sError.message}`);
      }

      setSaving(false);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  return (
    <div className="modal-bg open" style={{ zIndex: 1100 }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <div className="modal-head">
          <div className="modal-title">別のお客様のカルテにつなぎ直す</div>
          <button className="mclose" onClick={onClose}><i className="ti ti-x"></i></button>
        </div>
        <div className="modal-body" style={{ maxHeight: '70vh', overflowY: 'auto' }}>
          <div style={{ fontSize: 13, color: 'var(--ink-m)', marginBottom: 12, lineHeight: 1.7 }}>
            ご家族の携帯から予約が入ったときなど、来店記録が別のお客様のカルテに入ってしまったときに使います。
            いまは<b>{currentCustomerName ? `「${currentCustomerName} 様」` : 'どのカルテにも'}</b>につながっています。
          </div>
          <div className="f-row">
            <label className="f-label">つなぎ直すお客様（お名前・フリガナ・電話番号で検索）</label>
            <input className="f-input" type="text" value={query} onChange={(e) => { setQuery(e.target.value); setSelectedId(''); }} />
          </div>
          {loading && <div style={{ fontSize: 13, color: 'var(--ink-l)' }}>読み込み中…</div>}
          {!loading && matches.length === 0 && (
            <div style={{ fontSize: 13, color: 'var(--ink-l)' }}>
              見つかりません。まだ登録がないお客様は、先に顧客管理で「新規登録」してください。
            </div>
          )}
          {matches.map((d) => (
            <label
              key={d.id}
              style={{
                display: 'flex', gap: 10, alignItems: 'flex-start', padding: 10, marginBottom: 8, borderRadius: 8, cursor: 'pointer',
                border: `1px solid ${d.id === selectedId ? 'var(--accent)' : 'var(--sand)'}`,
              }}
            >
              <input type="radio" name="reassign-target" checked={d.id === selectedId} onChange={() => setSelectedId(d.id)} style={{ marginTop: 4 }} />
              <div style={{ fontSize: 14 }}>
                <div>
                  {d.name}{d.furigana && <span style={{ fontSize: 12, color: 'var(--ink-l)', marginLeft: 6 }}>{d.furigana}</span>}
                  {d.line_user_id && <span className="tag" style={{ marginLeft: 6, fontSize: 11, color: '#06C755', border: '1px solid #06C755' }}>LINE</span>}
                </div>
                <div style={{ fontSize: 12, color: 'var(--ink-l)', marginTop: 2 }}>
                  電話 {d.phone ?? '未入力'} ・ 来店{d.visit_count ?? 0}回 ・ 最終来店 {formatDateSlash(d.last_visit_on)}
                </div>
              </div>
            </label>
          ))}
          {loseLine && selected && (
            <div style={{ marginTop: 6, fontSize: 13, color: 'var(--ink-m)', lineHeight: 1.7 }}>
              ※「{selected.name} 様」はLINE連携していないので、この予約の前日リマインドや来店後のLINEは届かなくなります。
            </div>
          )}
          {error && <div style={{ marginTop: 14, fontSize: 14, color: 'var(--red)' }}>{error}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn-cancel" onClick={onClose}>キャンセル</button>
          <button className="btn-save" onClick={reassign} disabled={saving || !selected}>
            {saving ? 'つなぎ直しています…' : 'このお客様につなぎ直す'}
          </button>
        </div>
      </div>
    </div>
  );
}
