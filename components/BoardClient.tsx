'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { getBrowserSupabase } from '@/lib/supabase/client';
import {
  OPEN_HOUR,
  HOUR_W,
  STAFF_COL_W,
  MOBILE_BREAKPOINT,
  MOBILE_HOUR_W,
  MOBILE_STAFF_COL_W,
  HOURS,
  STATUS_DOT,
  STATUS_LABEL,
  STATUS_TAG_CLASS,
  TYPE_LABEL,
  TYPE_TAG_CLASS,
} from '@/lib/constants';
import { hhmm, toMinutes, yenK, formatDateShort, toISODate, initialsFromName } from '@/lib/format';
import EditBookingModal from './EditBookingModal';
import AddRetailToBookingModal from './AddRetailToBookingModal';
import type { Staff, BookingWithStaff, RetailSale } from '@/lib/types';
import { findMatchingCustomer, type MatchCandidate } from '@/lib/customer-match';
import { assignLanes } from '@/lib/board-layout';
import SquarePaymentReview, { type PaymentReview } from './SquarePaymentReview';
import LineLinkPanel from './LineLinkPanel';

function textOn(bg: string): string {
  const c = bg.replace('#', '');
  if (c.length < 6) return '#fff';
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#2D1A00' : '#fff';
}

interface Props {
  staff: Staff[];
  bookings: BookingWithStaff[];
  date: string;
  closedLabel?: string | null;
  capacityOverrides: { hour: number; minute: number; capacity: number }[];
  shifts: { staff_id: string; start_time: string; end_time: string }[];
  retailSales: RetailSale[];
  paymentReviews?: PaymentReview[];
}

// 30分単位で「残り受付可能数」を確認・調整できるよう、営業時間を30分刻みのコマに分割する
const HALF_SLOTS: { hour: number; minute: number }[] = HOURS.flatMap((h) => [
  { hour: h, minute: 0 },
  { hour: h, minute: 30 },
]);

export default function BoardClient({ staff, bookings, date, closedLabel, capacityOverrides, shifts, retailSales, paymentReviews = [] }: Props) {
  const router = useRouter();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<BookingWithStaff | null>(null);
  const [editing, setEditing] = useState<BookingWithStaff | null>(null);
  const [retailAddOpen, setRetailAddOpen] = useState(false);
  const [nowMin, setNowMin] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  // スマホ幅ではCSS側（globals.css）で列の幅を縮小しているため、
  // 予約ブロックの位置計算（px指定）もそれに合わせて切り替える
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`);
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  const hourW = isMobile ? MOBILE_HOUR_W : HOUR_W;
  const staffColW = isMobile ? MOBILE_STAFF_COL_W : STAFF_COL_W;

  useEffect(() => {
    const todayISO = toISODate(new Date());
    if (todayISO === date) {
      const tick = () => {
        const d = new Date();
        setNowMin(d.getHours() * 60 + d.getMinutes());
      };
      tick();
      const t = setInterval(tick, 60000);
      return () => clearInterval(t);
    }
    setNowMin(null);
  }, [date]);

  // オンライン予約（LINE・HotPepper・Square）がボード表示中に入っても気づけるよう、定期的に最新の状態に更新する
  // （過去・未来の日付を表示している時にまで自動更新すると、データ入力中に画面がちらついて
  // 　操作しづらくなるため、「今日」を見ている時だけ自動更新する）
  useEffect(() => {
    const todayISO = toISODate(new Date());
    if (todayISO !== date) return;
    const t = setInterval(() => router.refresh(), 60000);
    return () => clearInterval(t);
  }, [router, date]);

  // 月1〜2回だけ出勤するスタッフなど、その日に出勤しない人の行まで並ぶとボードが見づらくなるため、
  // 日表示では「その日にシフトがある人」だけを出す。
  // ・「フリー」は担当未定の予約を受けるための枠なので常に表示
  // ・シフトが無くても予約が入っている人は、予約を見落とさないよう表示
  // ・その日のシフトが1件も登録されていない（シフト未入力の日）は、従来どおり全員表示
  const onDutyStaff = useMemo(() => {
    if (shifts.length === 0) return staff;
    const onShift = new Set(shifts.map((sh) => sh.staff_id));
    const hasBooking = new Set(bookings.map((b) => b.staff_id));
    return staff.filter((s) => s.name === 'フリー' || onShift.has(s.id) || hasBooking.has(s.id));
  }, [staff, shifts, bookings]);

  const visibleStaff = onDutyStaff.filter((s) => !hidden.has(s.id));

  const byStaff = useMemo(() => {
    const map = new Map<string, BookingWithStaff[]>();
    for (const b of bookings) {
      const arr = map.get(b.staff_id) ?? [];
      arr.push(b);
      map.set(b.staff_id, arr);
    }
    return map;
  }, [bookings]);

  const retailByBooking = useMemo(() => {
    const map = new Map<string, RetailSale[]>();
    for (const r of retailSales) {
      if (!r.booking_id) continue;
      const arr = map.get(r.booking_id) ?? [];
      arr.push(r);
      map.set(r.booking_id, arr);
    }
    return map;
  }, [retailSales]);

  const deleteRetailSale = async (r: RetailSale) => {
    if (!window.confirm(`「${r.product_name}」（¥${r.amount.toLocaleString('ja-JP')}）を削除しますか？`)) return;
    const sb = getBrowserSupabase();
    await sb.from('retail_sales').delete().eq('id', r.id);
    router.refresh();
  };

  // 「フリー」は担当未定の予約を仮に割り当てるためのダミー枠で、実際に施術できる人員ではないため、
  // 残り受付可能数の計算からは除く（含めると実際は満席でも1枠分の余裕があるように見えてしまう）
  const freeStaffIds = useMemo(() => new Set(staff.filter((s) => s.name === 'フリー').map((s) => s.id)), [staff]);

  const capacityByHalf = useMemo(() => {
    const map = new Map<number, number>();
    for (const c of capacityOverrides) map.set(c.hour * 60 + c.minute, c.capacity);
    return map;
  }, [capacityOverrides]);

  // 手動設定が無い時間帯は、その30分に実際にシフトが入っているスタッフの人数を上限として自動計算する
  // （誰もシフトに入っていない時間は、受付可能数も0になる）
  const shiftCountByHalf = useMemo(() => {
    const map = new Map<number, number>();
    for (const { hour, minute } of HALF_SLOTS) {
      const hStart = hour * 60 + minute;
      const hEnd = hStart + 30;
      const workingIds = new Set(
        shifts
          .filter((sh) => !freeStaffIds.has(sh.staff_id) && toMinutes(sh.start_time) <= hStart && toMinutes(sh.end_time) >= hEnd)
          .map((sh) => sh.staff_id),
      );
      map.set(hStart, workingIds.size);
    }
    return map;
  }, [shifts, freeStaffIds]);

  const halfHourStats = useMemo(() => {
    return HALF_SLOTS.map(({ hour, minute }) => {
      const hStart = hour * 60 + minute;
      const hEnd = hStart + 30;
      const count = bookings.filter(
        (b) => toMinutes(b.start_time) < hEnd && toMinutes(b.end_time) > hStart,
      ).length;
      const capacity = capacityByHalf.get(hStart) ?? shiftCountByHalf.get(hStart) ?? 0;
      return { hour, minute, count, capacity, remaining: Math.max(capacity - count, 0) };
    });
  }, [bookings, capacityByHalf, shiftCountByHalf]);

  const adjustCapacity = async (hour: number, minute: number, delta: number) => {
    const stat = halfHourStats.find((hs) => hs.hour === hour && hs.minute === minute);
    if (!stat) return;
    const nextCapacity = Math.max(stat.count, stat.capacity + delta);
    const sb = getBrowserSupabase();
    const { error } = await sb.from('hourly_capacity').upsert(
      { capacity_date: date, hour, minute, capacity: nextCapacity },
      { onConflict: 'capacity_date,hour,minute' },
    );
    if (error) {
      alert('受付可能数の変更に失敗しました。データベースの更新（30分刻み対応）がまだの場合があります。管理者に確認してください。\n\n' + error.message);
      return;
    }
    router.refresh();
  };

  const summary = useMemo(() => {
    const visible = bookings.filter((b) => !hidden.has(b.staff_id));
    return {
      total: visible.length,
      visited: visible.filter((b) => b.status === 'visited').length,
      sales: visible.reduce((s, b) => s + (b.amount ?? 0), 0),
    };
  }, [bookings, hidden]);

  const toggleStaff = (id: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const shiftDate = (delta: number) => {
    const d = new Date(date + 'T00:00:00');
    d.setDate(d.getDate() + delta);
    router.push(`/board?date=${toISODate(d)}`);
  };

  const goToday = () => {
    router.push(`/board?date=${toISODate(new Date())}`);
  };

  // 前日・翌日・今日はよくクリックされるので、あらかじめ裏で読み込んでおき、
  // 実際にクリックした時の切り替えを速くする
  useEffect(() => {
    const prev = new Date(date + 'T00:00:00');
    prev.setDate(prev.getDate() - 1);
    const next = new Date(date + 'T00:00:00');
    next.setDate(next.getDate() + 1);
    router.prefetch(`/board?date=${toISODate(prev)}`);
    router.prefetch(`/board?date=${toISODate(next)}`);
    router.prefetch(`/board?date=${toISODate(new Date())}`);
  }, [date, router]);

  // HotPepper・Square経由の予約はお客様情報(customer_id)が紐付いていないことがある。
  // その場合、名前で既存のお客様を探し、見つからなければ新規作成してからこの予約に紐付ける
  const ensureCustomerLinked = async (b: BookingWithStaff): Promise<string | null> => {
    if (b.customer_id) return b.customer_id;
    const sb = getBrowserSupabase();
    // 名前の空白・「様」の有無の違いや、同名の登録が複数あっても既存のお客様を見つけられるようにする
    const { data: candidates } = await sb.from('customers').select('id,name,furigana,phone,line_user_id,customer_type,visit_count');
    const existing = findMatchingCustomer((candidates ?? []) as MatchCandidate[], { name: b.customer_name })?.customer;
    let customerId = existing?.id as string | undefined;
    if (!customerId) {
      const { data: created, error: createError } = await sb
        .from('customers')
        .insert({
          name: b.customer_name,
          initials: initialsFromName(b.customer_name),
          customer_type: b.customer_type,
        })
        .select('id')
        .single();
      if (createError || !created) {
        alert('お客様情報の作成に失敗しました。\n\n' + (createError?.message ?? ''));
        return null;
      }
      customerId = created.id;
    }
    const { error: linkError } = await sb.from('bookings').update({ customer_id: customerId }).eq('id', b.id);
    if (linkError) {
      alert('予約とお客様情報の紐付けに失敗しました。\n\n' + linkError.message);
      return null;
    }
    return customerId ?? null;
  };

  const openKarte = async (b: BookingWithStaff) => {
    setBusy(true);
    const customerId = await ensureCustomerLinked(b);
    setBusy(false);
    if (!customerId) return;
    router.push(`/karte/${customerId}?date=${b.booking_date}&time=${b.start_time.slice(0, 5)}`);
  };

  const markVisited = async (b: BookingWithStaff) => {
    setBusy(true);
    const sb = getBrowserSupabase();
    await sb.from('bookings').update({ status: 'visited' }).eq('id', b.id);
    const customerId = await ensureCustomerLinked(b);
    if (customerId) {
      const { error: treatmentError } = await sb.from('treatment_records').upsert(
        {
          booking_id: b.id,
          customer_id: customerId,
          staff_id: b.staff_id,
          performed_on: b.booking_date,
          menu: b.menu,
          amount: b.amount,
          note: b.note,
        },
        { onConflict: 'booking_id' },
      );
      if (treatmentError) {
        alert('予約は「来店済み」にしましたが、カルテへの反映に失敗しました。\n\n' + treatmentError.message);
      }
    }
    setBusy(false);
    setSelected(null);
    router.refresh();
  };

  /**
   * 間違えて「来店済み」になった予約を「確定」に戻す。
   * 来店済みにした時に作られたカルテ（施術履歴）も消し、
   * Squareの会計がひもづいていた場合は「要確認」に戻して選び直せるようにする。
   */
  const undoVisited = async (b: BookingWithStaff) => {
    if (
      !window.confirm(
        `${b.customer_name} 様の予約を「来店済み」から「確定」に戻しますか？\n\nこの予約から作られたカルテの施術履歴も一緒に消えます（店販の記録は残ります）。`,
      )
    )
      return;
    setBusy(true);
    const sb = getBrowserSupabase();
    const { error: statusError } = await sb.from('bookings').update({ status: 'confirmed' }).eq('id', b.id);
    if (statusError) {
      alert('「確定」に戻せませんでした。\n\n' + statusError.message);
      setBusy(false);
      return;
    }
    const { error: treatmentError } = await sb.from('treatment_records').delete().eq('booking_id', b.id);
    await sb
      .from('square_payments')
      .update({ booking_id: null, match_status: 'needs_review', note: '来店済みを取り消したため、選び直してください' })
      .eq('booking_id', b.id);
    if (treatmentError) {
      alert('予約は「確定」に戻しましたが、カルテの施術履歴を消せませんでした。カルテから手で削除してください。\n\n' + treatmentError.message);
    }
    setBusy(false);
    setSelected(null);
    router.refresh();
  };

  const cancelBooking = async (b: BookingWithStaff) => {
    if (!window.confirm(`${b.customer_name} 様の予約をキャンセル（削除）しますか？`)) return;
    setBusy(true);
    // Squareに登録済みの予約（Square発・agio発どちらも）は、Square側の予約も一緒に取り消す
    if (b.square_booking_id) {
      const res = await fetch('/api/square-cancel-booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId: b.id }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error ?? 'キャンセルに失敗しました。');
        setBusy(false);
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (data.squareCancelFailed) {
        alert('agioの予約は削除しました。ただしSquare側の予約は削除できなかったため、Square側は手動で確認してください。');
      }
    } else {
      const sb = getBrowserSupabase();
      await sb.from('bookings').delete().eq('id', b.id);
    }
    setBusy(false);
    setSelected(null);
    router.refresh();
  };

  const rowBodyWidth = `calc(var(--hourw) * ${HOURS.length})`;
  const nowLeft = nowMin !== null ? staffColW + ((nowMin - OPEN_HOUR * 60) / 60) * hourW : 0;
  const nowVisible =
    nowMin !== null && nowMin >= OPEN_HOUR * 60 && nowMin <= (OPEN_HOUR + HOURS.length) * 60;

  return (
    <div className="page-wrap">
      {/* controls */}
      <div className="board-controls">
        <div className="cal-nav-row">
          <div className="cal-arrow" onClick={() => shiftDate(-1)}><i className="ti ti-chevron-left"></i></div>
          <div className="cal-today">{formatDateShort(date)}</div>
          {closedLabel && <span className="tag" style={{ background: '#F6E4E2', color: 'var(--red)' }}>{closedLabel}</span>}
          <div className="cal-arrow" onClick={() => shiftDate(1)}><i className="ti ti-chevron-right"></i></div>
          <button className="btn-sm" onClick={goToday}>今日</button>
        </div>
        <div className="view-tabs">
          <div className="view-tab active">日</div>
          <Link href={`/board?view=week&date=${date}`} className="view-tab">週</Link>
          <Link href={`/board?view=month&date=${date}`} className="view-tab">月</Link>
        </div>
        <div className="bc-sep"></div>
        <div className="filter-staff">
          {onDutyStaff.map((s) => {
            const on = !hidden.has(s.id);
            return (
              <div
                key={s.id}
                className={`staff-chip${on ? ' on' : ''}`}
                onClick={() => toggleStaff(s.id)}
                style={on ? { background: s.bg_color, color: s.fg_color, borderColor: 'transparent' } : { opacity: 0.5 }}
              >
                <div className="staff-dot" style={{ background: s.color }}></div>
                {s.name}
              </div>
            );
          })}
        </div>
        <div className="bc-summary">
          <div className="bc-sum-item">予約<span className="bc-sum-val">{summary.total}件</span></div>
          <div className="bc-sum-item">来店済<span className="bc-sum-val" style={{ color: 'var(--green)' }}>{summary.visited}</span></div>
          <div className="bc-sum-item">売上<span className="bc-sum-val">{yenK(summary.sales)}</span></div>
        </div>
      </div>

      <SquarePaymentReview reviews={paymentReviews} bookings={bookings} />

      {/* board */}
      <div className="board-scroll">
        <div className="board-grid">
          <div className="board-head-row">
            <div className="board-corner">時刻</div>
            {HOURS.map((h) => (
              <div className="time-col-head" key={h}>{h}:00</div>
            ))}
          </div>

          <div className="board-summary-row" style={{ top: 56 }}>
            <div className="board-summary-label">予約数</div>
            {halfHourStats.map((hs) => (
              <div
                className="summary-cell"
                key={`${hs.hour}-${hs.minute}`}
                style={{ width: 'calc(var(--hourw) / 2)', background: hs.minute === 30 ? 'rgba(245,240,232,0.4)' : undefined }}
              >
                {hs.count}
              </div>
            ))}
          </div>
          <div className="board-summary-row" style={{ top: 88 }}>
            <div className="board-summary-label">残り受付可能数</div>
            {halfHourStats.map((hs) => (
              <div
                className="summary-cell"
                key={`${hs.hour}-${hs.minute}`}
                style={{ width: 'calc(var(--hourw) / 2)', gap: 2, fontSize: 12, background: hs.minute === 30 ? 'rgba(245,240,232,0.4)' : undefined }}
              >
                <i
                  className="ti ti-minus"
                  style={{ fontSize: 11, color: 'var(--ink-l)', cursor: 'pointer', padding: 2, position: 'relative', zIndex: 2 }}
                  onClick={() => adjustCapacity(hs.hour, hs.minute, -1)}
                ></i>
                <span style={{ minWidth: 14, textAlign: 'center', position: 'relative', zIndex: 2, ...(hs.remaining === 0 ? { color: 'var(--red)', fontWeight: 600 } : undefined) }}>
                  {hs.remaining}
                </span>
                <i
                  className="ti ti-plus"
                  style={{ fontSize: 11, color: 'var(--ink-l)', cursor: 'pointer', padding: 2, position: 'relative', zIndex: 2 }}
                  onClick={() => adjustCapacity(hs.hour, hs.minute, 1)}
                ></i>
              </div>
            ))}
          </div>

          <div className="board-body">
            {visibleStaff.map((s) => {
              const list = byStaff.get(s.id) ?? [];
              // 時間が重なる予約はカードが重ならないよう段に分けて表示する
              const placements = assignLanes(
                list.map((b) => ({ id: b.id, start: toMinutes(b.start_time), end: toMinutes(b.end_time) })),
              );
              return (
                <div className="staff-row" key={s.id}>
                  <div className="staff-row-head">
                    <div className="sh-avatar" style={{ background: s.bg_color, color: s.fg_color }}>{s.initials}</div>
                    <div>
                      <div className="sh-name" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        {s.name}
                        {s.employment_type === 'contract' && (
                          <span className="tag tag-pend" style={{ fontSize: 11, padding: '1px 5px' }}>委託</span>
                        )}
                      </div>
                      <div className="sh-count">{list.length}件</div>
                    </div>
                  </div>
                  <div className="staff-row-body" style={{ width: rowBodyWidth }}>
                    {HOURS.map((h) => (
                      <div className="hour-cell-v" key={h}><div className="half-line-v"></div></div>
                    ))}
                    {list.map((b) => {
                      const bg = b.staff?.color ?? s.color;
                      const fg = textOn(bg);
                      const left = ((toMinutes(b.start_time) - OPEN_HOUR * 60) / 60) * hourW;
                      const width = ((toMinutes(b.end_time) - toMinutes(b.start_time)) / 60) * hourW;
                      const hasRetail = (retailByBooking.get(b.id) ?? []).length > 0;
                      const { lane, lanes } = placements.get(b.id) ?? { lane: 0, lanes: 1 };
                      const laneStyle =
                        lanes > 1
                          ? {
                              top: `calc(6px + (100% - 12px) * ${lane} / ${lanes})`,
                              height: `calc((100% - 12px) / ${lanes} - 2px)`,
                              bottom: 'auto',
                            }
                          : undefined;
                      return (
                        <div
                          key={b.id}
                          className="booking-block"
                          style={{ left, width, background: bg, color: fg, ...laneStyle }}
                          onClick={() => setSelected(b)}
                        >
                          <div className="bb-time">{hhmm(b.start_time)} — {hhmm(b.end_time)}</div>
                          <div className="bb-name">{b.customer_name}</div>
                          <div className="bb-menu">{b.menu}</div>
                          {hasRetail && (
                            <i className="ti ti-shopping-bag" title="店販あり" style={{ position: 'absolute', top: 5, left: 5, fontSize: 11 }}></i>
                          )}
                          <div className="bb-status" style={{ background: STATUS_DOT[b.status] }}></div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {nowVisible && (
              <div className="now-line-v" style={{ left: nowLeft }}>
                <div className="now-badge">
                  NOW {String(Math.floor((nowMin as number) / 60)).padStart(2, '0')}:{String((nowMin as number) % 60).padStart(2, '0')}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* drawer */}
      {selected && (
        <div className="drawer-bg open" onClick={(e) => { if (e.target === e.currentTarget) setSelected(null); }}>
          <div className="drawer">
            <div className="drawer-head">
              <div className="drawer-title">{selected.customer_name}</div>
              <button className="drawer-close" onClick={() => setSelected(null)}><i className="ti ti-x"></i></button>
            </div>
            <div className="drawer-body">
              <div className="drawer-row">
                <div className="drawer-icon" style={{ background: 'var(--accent-l)', color: 'var(--accent)' }}><i className="ti ti-clock"></i></div>
                <div><div className="drawer-label">時間</div><div className="drawer-val">{hhmm(selected.start_time)} — {hhmm(selected.end_time)}</div></div>
              </div>
              <div className="drawer-row">
                <div className="drawer-icon" style={{ background: 'var(--gold-l)', color: 'var(--gold-d)' }}><i className="ti ti-scissors"></i></div>
                <div><div className="drawer-label">メニュー</div><div className="drawer-val">{selected.menu}</div></div>
              </div>
              <div className="drawer-row">
                <div className="drawer-icon" style={{ background: 'var(--sand)', color: 'var(--ink-m)' }}><i className="ti ti-shopping-bag"></i></div>
                <div style={{ flex: 1 }}>
                  <div className="drawer-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    店販
                    <button className="btn-sm" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setRetailAddOpen(true)}>
                      <i className="ti ti-plus"></i>追加
                    </button>
                  </div>
                  <div className="drawer-val">
                    {(retailByBooking.get(selected.id) ?? []).length > 0 ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {(retailByBooking.get(selected.id) ?? []).map((r) => (
                          <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span>{r.product_name}（¥{r.amount.toLocaleString('ja-JP')}）</span>
                            <i
                              className="ti ti-x"
                              style={{ fontSize: 13, color: 'var(--ink-l)', cursor: 'pointer' }}
                              onClick={() => deleteRetailSale(r)}
                              title="この店販を削除"
                            ></i>
                          </div>
                        ))}
                      </div>
                    ) : '—'}
                  </div>
                </div>
              </div>
              <div className="drawer-row">
                <div className="drawer-icon" style={{ background: 'var(--sand)', color: 'var(--ink-m)' }}><i className="ti ti-user"></i></div>
                <div><div className="drawer-label">担当スタイリスト</div><div className="drawer-val">{selected.staff?.name ?? '—'}</div></div>
              </div>
              <div className="drawer-row">
                <div className="drawer-icon" style={{ background: 'var(--sand)', color: 'var(--ink-m)' }}><i className="ti ti-tag"></i></div>
                <div>
                  <div className="drawer-label">ステータス / 区分</div>
                  <div className="drawer-val" style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                    <span className={`tag ${STATUS_TAG_CLASS[selected.status]}`}>{STATUS_LABEL[selected.status]}</span>
                    <span className={`tag ${TYPE_TAG_CLASS[selected.customer_type]}`}>{TYPE_LABEL[selected.customer_type]}</span>
                  </div>
                </div>
              </div>
              <div className="drawer-row">
                <div className="drawer-icon" style={{ background: 'var(--accent-l)', color: 'var(--accent)' }}><i className="ti ti-currency-yen"></i></div>
                <div><div className="drawer-label">金額</div><div className="drawer-val" style={{ fontFamily: "'Cormorant Garamond',serif", fontSize: 22 }}>{'¥' + (selected.amount ?? 0).toLocaleString('ja-JP')}</div></div>
              </div>
              <div className="drawer-row" style={{ border: 'none' }}>
                <div className="drawer-icon" style={{ background: 'var(--sand)', color: 'var(--ink-m)' }}><i className="ti ti-note"></i></div>
                <div><div className="drawer-label">メモ</div><div className="drawer-val">{selected.note || '—'}</div></div>
              </div>
            </div>
            {selected.customer_id && (
              <div style={{ padding: '0 20px' }}>
                <LineLinkPanel
                  bookingId={selected.id}
                  customerId={selected.customer_id}
                  bookingDate={date}
                  status={selected.status}
                />
              </div>
            )}
            <div className="drawer-actions">
              <button
                className="daction daction-karte"
                disabled={busy}
                onClick={() => openKarte(selected)}
              >
                <i className="ti ti-id-badge"></i>カルテを開く
              </button>
              <button className="daction" style={{ background: 'var(--sand)', color: 'var(--ink)' }} disabled={busy} onClick={() => setEditing(selected)}><i className="ti ti-edit"></i>編集</button>
              {selected.status === 'visited' ? (
                <button className="daction" style={{ background: 'var(--sand)', color: 'var(--ink)' }} disabled={busy} onClick={() => undoVisited(selected)}><i className="ti ti-arrow-back-up"></i>来店済みを取り消す</button>
              ) : (
                <button className="daction daction-done" disabled={busy} onClick={() => markVisited(selected)}><i className="ti ti-check"></i>来店済みに</button>
              )}
              <button className="daction daction-cancel" disabled={busy} onClick={() => cancelBooking(selected)}><i className="ti ti-x"></i>キャンセル</button>
            </div>
          </div>
        </div>
      )}

      {editing && (
        <EditBookingModal
          open={!!editing}
          onClose={() => { setEditing(null); setSelected(null); }}
          booking={editing}
          staff={staff}
        />
      )}

      {selected && retailAddOpen && (
        <AddRetailToBookingModal
          open={retailAddOpen}
          onClose={() => setRetailAddOpen(false)}
          bookingId={selected.id}
          customerId={selected.customer_id}
          staffId={selected.staff_id}
          saleDate={selected.booking_date}
        />
      )}
    </div>
  );
}
