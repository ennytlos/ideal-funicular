// src/app/api/notifications/subscribe/handler.ts
// Stores and removes Web Push / iOS 16.4+ PWA push subscriptions in Firestore (`web_push_subscriptions`).

import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { adminAuth, adminDb, getAuthToken } from '../../../../lib/firebase-admin';

interface IncomingSubscription {
  endpoint?: string;
  expirationTime?: number | null;
  keys?: {
    p256dh?: string;
    auth?: string;
  };
}

function getSubscriptionDocId(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex');
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const subscription = body?.subscription as IncomingSubscription | undefined;
    const rawPlatform = typeof body?.platform === 'string' ? body.platform : 'web';
    const platform = rawPlatform === 'ios-pwa' ? 'ios-pwa' : 'web';
    const userAgent = typeof body?.userAgent === 'string' ? body.userAgent.slice(0, 250) : null;

    if (
      !subscription?.endpoint ||
      typeof subscription.endpoint !== 'string' ||
      !subscription.endpoint.startsWith('https://') ||
      !subscription.keys?.p256dh ||
      !subscription.keys?.auth
    ) {
      return NextResponse.json(
        { error: 'Invalid Web Push subscription payload.' },
        { status: 400 }
      );
    }

    // Optional authentication — both guests and signed-in users can subscribe
    let uid: string | null = null;
    const token = getAuthToken(request);
    if (token) {
      try {
        const decoded = await adminAuth.verifyIdToken(token);
        uid = decoded.uid;
      } catch {
        uid = null;
      }
    }

    const docId = getSubscriptionDocId(subscription.endpoint);
    const nowIso = new Date().toISOString();

    await adminDb.collection('web_push_subscriptions').doc(docId).set(
      {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.keys.p256dh,
          auth: subscription.keys.auth,
        },
        userId: uid,
        platform,
        userAgent,
        updatedAt: nowIso,
        lastSeenAt: Date.now(),
      },
      { merge: true }
    );

    return NextResponse.json({ success: true, id: docId, platform });
  } catch (err: any) {
    console.error('Error saving web push subscription:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to save push subscription.' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
    if (!endpoint) {
      return NextResponse.json({ error: 'Missing endpoint.' }, { status: 400 });
    }

    const docId = getSubscriptionDocId(endpoint);
    await adminDb.collection('web_push_subscriptions').doc(docId).delete();
    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error('Error deleting web push subscription:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to remove push subscription.' },
      { status: 500 }
    );
  }
}
