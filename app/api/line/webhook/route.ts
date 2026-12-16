import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { getServerSupabase } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

function verifySignature(body: string, signature: string, secret: string): boolean {
  const hash = crypto.createHmac('SHA256', secret).update(body).digest('base64');
  return `sha256=${hash}` === signature;
}

export async function POST(req: NextRequest) {
  const channelSecret = process.env.LINE_CHANNEL_SECRET;
  if (!channelSecret) return NextResponse.json({ error: 'no secret' }, { status: 500 });

  const rawBody = await req.text();
  const signature = req.headers.get('x-line-signature') ?? '';

  if (!verifySignature(rawBody, signature, channelSecret)) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 });
  }

  const body = JSON.parse(rawBody);
  const sb = getServerSupabase();

  for (const event of body.events ?? []) {
    if (event.type !== 'message' || event.message?.type !== 'text') continue;
    const text: string = event.message.text ?? '';
    if (!text.startsWith('LINK:')) continue;

    const token = text.slice(5).trim();
    const lineUserId: string = event.source?.userId;
    if (!token || !lineUserId) continue;

    // トークンが一致する顧客を探してLINE IDを紐づけ
    const { data: customer } = await sb
      .from('customers')
      .select('id')
      .eq('line_link_token', token)
      .maybeSingle();

    if (!customer) continue;

    await sb
      .from('customers')
      .update({ line_user_id: lineUserId })
      .eq('id', customer.id);

    // 連携完了メッセージを返信
    await sendLineReply(event.replyToken, 'LINE連携が完了しました！\n次回ご予約の前日にリマインドをお送りします。');
  }

  return NextResponse.json({ ok: true });
}

async function sendLineReply(replyToken: string, text: string) {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return;
  await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ replyToken, messages: [{ type: 'text', text }] }),
  });
}
