import { NextRequest, NextResponse } from 'next/server';
import { getServerSupabase } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

// Vercel Cron または手動呼び出し用
// 毎朝10時（JST）= 01:00 UTC に実行
export async function GET(req: NextRequest) {
  // cronシークレットで保護
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const auth = req.headers.get('authorization');
    if (auth !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }
  }

  const channelToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!channelToken) return NextResponse.json({ error: 'no token' }, { status: 500 });

  const sb = getServerSupabase();

  // 明日の日付
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowISO = tomorrow.toISOString().slice(0, 10);

  // 明日の予約でLINE連携済み顧客を取得
  const { data: bookings } = await sb
    .from('bookings')
    .select(`
      id, start_time, end_time, menu, customer_name,
      customers!customer_id ( line_user_id, name ),
      staff:staff_id ( name )
    `)
    .eq('booking_date', tomorrowISO)
    .in('status', ['confirmed', 'tentative'])
    .not('customer_id', 'is', null);

  if (!bookings?.length) return NextResponse.json({ sent: 0 });

  let sent = 0;
  for (const b of bookings as any[]) {
    const lineUserId = b.customers?.line_user_id;
    if (!lineUserId) continue;

    const start = (b.start_time ?? '').slice(0, 5);
    const end   = (b.end_time ?? '').slice(0, 5);
    const text =
      `【agio】明日のご予約リマインド\n\n` +
      `${b.customer_name ?? b.customers?.name} 様\n` +
      `明日のご予約をお知らせします。\n\n` +
      `📅 日時：明日 ${start}〜${end}\n` +
      `✂️ メニュー：${b.menu}\n` +
      `👤 担当：${b.staff?.name ?? ''}\n\n` +
      `ご不明点はお気軽にご連絡ください。`;

    await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${channelToken}`,
      },
      body: JSON.stringify({
        to: lineUserId,
        messages: [{ type: 'text', text }],
      }),
    });
    sent++;
  }

  return NextResponse.json({ sent, date: tomorrowISO });
}
