// src/app/api/payment/initialize/route.ts
// Creates a Paystack transaction for purchasing a book (read access or PDF download).

import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, adminDb, getAuthToken } from '../../../../lib/firebase-admin';
import { initializeTransaction, generateReference, generateRamadanReference } from '../../../../lib/paystack';
import { getTipLimits } from '../../../../constants/payment';
import { APP_BASE_URL } from '../../../../lib/links';
import {
  RAMADAN_CAMPAIGN_ID,
  RAMADAN_MAX_CONTRIBUTION,
  RAMADAN_MAX_MESSAGE_LENGTH,
  RAMADAN_MIN_CONTRIBUTION,
} from '../../../../constants/ramadan';

const ALLOWED_PROD_HOSTS = new Set(['noorlibrary.com.ng', 'www.noorlibrary.com.ng']);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Per-IP sliding-window rate limiter to deter stolen-card testing bots
const INIT_WINDOW_MS = 60_000;
const MAX_INIT_PER_WINDOW = 8;
const ipHits = new Map<string, number[]>();

function isRateLimited(request: NextRequest): boolean {
  const forwarded = request.headers.get('x-forwarded-for');
  const ip =
    (forwarded ? forwarded.split(',')[0].trim() : request.headers.get('x-real-ip')?.trim()) ||
    'unknown';
  const now = Date.now();
  const recent = (ipHits.get(ip) || []).filter((ts) => now - ts < INIT_WINDOW_MS);
  if (recent.length >= MAX_INIT_PER_WINDOW) {
    ipHits.set(ip, recent);
    return true;
  }
  recent.push(now);
  ipHits.set(ip, recent);

  // Opportunistic memory cleanup
  if (ipHits.size > 2000) {
    for (const [key, timestamps] of ipHits.entries()) {
      if (timestamps.every((ts) => now - ts >= INIT_WINDOW_MS)) {
        ipHits.delete(key);
      }
    }
  }
  return false;
}

function resolveSafeAppUrl(request: NextRequest): string {
  const rawHost = (request.headers.get('host') || '').trim().toLowerCase();
  if (ALLOWED_PROD_HOSTS.has(rawHost)) {
    return `https://${rawHost}`;
  }
  if (
    process.env.NODE_ENV !== 'production' &&
    /^localhost(:\d+)?$|^127\.0\.0\.1(:\d+)?$/.test(rawHost)
  ) {
    return `http://${rawHost}`;
  }
  return APP_BASE_URL.replace(/\/+$/, '');
}

function calculateGrossAmount(netAmount: number, currency: string): number {
  if (currency === 'NGN') {
    // Paystack local fee: 1.5% + NGN 100
    // Waived NGN 100 flat fee for transactions under NGN 2,500
    // Capped at NGN 2,000 fee (which occurs when fee would be >= 2000, i.e. net amount >= 124,666.67)
    if (netAmount >= 124666.67) {
      return netAmount + 2000;
    }
    // Check if the transaction with the flat fee is under 2500.
    // If netAmount / 0.985 < 2500, then it is under 2500 and flat fee is waived.
    // netAmount < 2500 * 0.985 = 2462.5
    if (netAmount < 2462.5) {
      return Math.ceil((netAmount / 0.985) * 100) / 100;
    }
    // Otherwise, with flat fee of 100
    return Math.ceil(((netAmount + 100) / 0.985) * 100) / 100;
  } else {
    // International fee: 3.9% (no flat fee / cap in transaction currency)
    return Math.ceil((netAmount / 0.961) * 100) / 100;
  }
}

export async function POST(request: NextRequest) {
  // 0. Rate limit payment initialization attempts per IP to stop card-testing bots
  if (isRateLimited(request)) {
    return NextResponse.json(
      { error: 'Too many payment attempts. Please wait a minute and try again.' },
      { status: 429 },
    );
  }

  // 1. Optional Auth check (allow anonymous tips)
  const token = getAuthToken(request);
  let uid = 'anonymous';
  let email = '';

  if (token) {
    try {
      const decoded = await adminAuth.verifyIdToken(token);
      uid = decoded.uid;
      email = decoded.email ?? '';
    } catch {
      // Non-fatal — invalid token behaves as anonymous
    }
  }

  // 2. Parse request
  const body = await request.json() as { 
    bookId?: string; 
    seriesId?: string;
    courseId?: string;
    type: 'read' | 'download' | 'tip' | 'series' | 'course' | 'outreach' | 'create_course'; 
    amount?: number; 
    message?: string; 
    email?: string;
    currency?: string;
    campaignId?: string;
    outreachTarget?: string;
    outreachContentId?: string;
    outreachTitle?: string;
    outreachMessage?: string;
  };
  const { bookId, seriesId, courseId, type, amount, message, currency, campaignId } = body;
  if (!type) return NextResponse.json({ error: 'Missing type' }, { status: 400 });
  if (campaignId && (type !== 'tip' || campaignId !== RAMADAN_CAMPAIGN_ID)) {
    return NextResponse.json({ error: 'Invalid donation campaign' }, { status: 400 });
  }

  // Require authentication for book, series, course and outreach purchases
  if (type !== 'tip' && uid === 'anonymous') {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });
  }

  let amountPrice = 0;
  let callbackUrl = '';
  let metadata: Record<string, unknown> = {};

  const appUrl = resolveSafeAppUrl(request);
  const reference =
    type === 'tip' && campaignId === RAMADAN_CAMPAIGN_ID
      ? generateRamadanReference()
      : generateReference(type);

  // Handle default currencies
  const defaultStoreCurrency = process.env.NEXT_PUBLIC_PAYSTACK_CURRENCY ?? 'NGN';
  const currencyVal = type === 'tip' ? (currency || 'NGN').toUpperCase() : defaultStoreCurrency;

  if (type === 'tip') {
    const cleanMessage = typeof message === 'string'
      ? message.trim().slice(0, RAMADAN_MAX_MESSAGE_LENGTH)
      : '';

    if (campaignId) {
      if (currencyVal !== 'NGN') {
        return NextResponse.json({ error: 'Ramadan campaign contributions must be in NGN' }, { status: 400 });
      }
      if (
        typeof amount !== 'number' ||
        !Number.isSafeInteger(amount) ||
        amount < RAMADAN_MIN_CONTRIBUTION ||
        amount > RAMADAN_MAX_CONTRIBUTION
      ) {
        return NextResponse.json(
          {
            error: `Contribution amount must be a whole number between ₦${RAMADAN_MIN_CONTRIBUTION.toLocaleString('en-NG')} and ₦${RAMADAN_MAX_CONTRIBUTION.toLocaleString('en-NG')}.`,
          },
          { status: 400 },
        );
      }
    } else {
      const limits = getTipLimits(currencyVal);
      if (!amount || amount < limits.min) {
        return NextResponse.json({ error: `Minimum tip amount for ${currencyVal} is ${limits.min}` }, { status: 400 });
      }
      if (amount > limits.max) {
        return NextResponse.json({ error: `Maximum tip amount for ${currencyVal} is ${limits.max}` }, { status: 400 });
      }
    }

    const candidateEmail = (email || body.email || '').trim().toLowerCase();
    if (campaignId && (!candidateEmail || candidateEmail.length > 254 || !EMAIL_REGEX.test(candidateEmail))) {
      return NextResponse.json(
        { error: 'Please provide a valid email address for your Paystack receipt.' },
        { status: 400 },
      );
    }
    email = candidateEmail && EMAIL_REGEX.test(candidateEmail)
      ? candidateEmail
      : 'anonymous@noorlibrary.com.ng';

    amountPrice = amount;
    if (!Number.isSafeInteger(Math.round(calculateGrossAmount(amountPrice, currencyVal) * 100))) {
      return NextResponse.json({ error: 'Contribution amount is too large to process' }, { status: 400 });
    }
    callbackUrl = `${appUrl}/api/payment/verify?ref=${encodeURIComponent(reference)}&uid=${encodeURIComponent(uid)}&type=tip&currency=${encodeURIComponent(currencyVal)}${campaignId ? `&campaignId=${encodeURIComponent(campaignId)}` : ''}`;
    metadata = {
      uid,
      type: 'tip',
      amount,
      message: cleanMessage,
      email,
      ...(campaignId ? { campaignId } : {}),
    };
  } else if (type === 'series') {
    if (!seriesId) return NextResponse.json({ error: 'Missing seriesId' }, { status: 400 });

    // 3. Fetch series to get price
    const seriesDoc = await adminDb.collection('series').doc(seriesId).get();
    if (!seriesDoc.exists) return NextResponse.json({ error: 'Series not found' }, { status: 404 });

    const seriesData = seriesDoc.data()!;
    amountPrice = seriesData.price || 0;

    if (amountPrice <= 0) {
      return NextResponse.json({ error: 'This series is free — no payment needed' }, { status: 400 });
    }
    callbackUrl = `${appUrl}/api/payment/verify?ref=${reference}&uid=${uid}&seriesId=${seriesId}&type=${type}`;
    metadata = { uid, seriesId, type, seriesTitle: seriesData.title };
  } else if (type === 'course') {
    if (!courseId) return NextResponse.json({ error: 'Missing courseId' }, { status: 400 });

    // 3. Fetch course to get price
    const courseDoc = await adminDb.collection('courses').doc(courseId).get();
    if (!courseDoc.exists) return NextResponse.json({ error: 'Course not found' }, { status: 404 });

    const courseData = courseDoc.data()!;
    amountPrice = courseData.price || 0;

    if (amountPrice <= 0) {
      return NextResponse.json({ error: 'This course is free — no payment needed' }, { status: 400 });
    }
    callbackUrl = `${appUrl}/api/payment/verify?ref=${reference}&uid=${uid}&courseId=${courseId}&type=${type}`;
    metadata = { uid, courseId, type, courseTitle: courseData.title };
  } else if (type === 'create_course') {
    if (!courseId) return NextResponse.json({ error: 'Missing courseId' }, { status: 400 });
    // Storage boost fee: ₦3,000 for each +100MB of extra course storage (or legacy 5k/10k)
    if (!amount || (amount % 3000 !== 0 && amount !== 5000 && amount !== 10000)) {
      return NextResponse.json({ error: 'Invalid amount for course storage boost (₦3,000 per +100MB)' }, { status: 400 });
    }
    
    // Check if course exists
    const courseDoc = await adminDb.collection('courses').doc(courseId).get();
    if (!courseDoc.exists) return NextResponse.json({ error: 'Course not found' }, { status: 404 });
    const courseData = courseDoc.data()!;
    if (courseData.creatorId !== uid) {
      return NextResponse.json({ error: 'Unauthorised course owner' }, { status: 403 });
    }

    amountPrice = amount;
    email = email || body.email || 'creator@noorlibrary.com.ng';
    callbackUrl = `${appUrl}/api/payment/verify?ref=${reference}&uid=${uid}&courseId=${courseId}&type=${type}&amount=${amount}`;
    metadata = { uid, courseId, type, amount, courseTitle: courseData.title };
  } else if (type === 'outreach') {
    if (!amount) return NextResponse.json({ error: 'Missing amount' }, { status: 400 });
    amountPrice = amount;
    email = email || body.email || 'creator@noorlibrary.com.ng';
    callbackUrl = `${appUrl}/api/payment/verify?ref=${reference}&uid=${uid}&type=${type}&outreachTitle=${encodeURIComponent(body.outreachTitle || '')}&outreachMessage=${encodeURIComponent(body.outreachMessage || '')}&outreachTarget=${body.outreachTarget || 'followers'}&outreachContentId=${body.outreachContentId || 'followers'}`;
    metadata = { 
      uid, 
      type, 
      outreachTitle: body.outreachTitle || '', 
      outreachMessage: body.outreachMessage || '', 
      outreachTarget: body.outreachTarget || 'followers', 
      outreachContentId: body.outreachContentId || 'followers' 
    };
  } else {
    if (!bookId) return NextResponse.json({ error: 'Missing bookId' }, { status: 400 });

    // 3. Fetch book to get price
    const bookDoc = await adminDb.collection('books').doc(bookId).get();
    if (!bookDoc.exists) return NextResponse.json({ error: 'Book not found' }, { status: 404 });

    const book = bookDoc.data()!;
    amountPrice = type === 'read' ? book.price : book.downloadPrice;

    if (amountPrice <= 0) {
      return NextResponse.json({ error: 'This book is free — no payment needed' }, { status: 400 });
    }
    callbackUrl = `${appUrl}/api/payment/verify?ref=${reference}&uid=${uid}&bookId=${bookId}&type=${type}`;
    metadata = { uid, bookId, type, bookTitle: book.title };
  }

  // Calculate gross amount where payer bears gateway charges
  const grossAmount = calculateGrossAmount(amountPrice, currencyVal);

  // Paystack amounts are in the smallest unit (kobo/cents = × 100)
  const multiplier = 100;
  const amountSmallest = Math.round(grossAmount * multiplier);

  const result = await initializeTransaction({
    email,
    amountKobo: amountSmallest,
    reference,
    callbackUrl,
    metadata,
    currency: currencyVal,
  });

  if (!result.status) {
    return NextResponse.json({ error: 'Paystack init failed' }, { status: 500 });
  }

  return NextResponse.json({ url: result.data.authorization_url, reference });
}
