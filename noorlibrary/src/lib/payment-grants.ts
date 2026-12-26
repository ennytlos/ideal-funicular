// src/lib/payment-grants.ts
// Unified, idempotent access granting and payment ledger logging for Web and Mobile.

import { adminDb } from './firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import type { PaystackVerifyResponse } from './paystack';
import {
  RAMADAN_CAMPAIGN_ID,
  RAMADAN_MAX_MESSAGE_LENGTH,
  RAMADAN_REFERENCE_PREFIX,
} from '../constants/ramadan';

export interface GrantAccessOptions {
  reference: string;
  uid: string;
  type?: string | null;
  paystackResult: PaystackVerifyResponse;
  bookId?: string | null;
  seriesId?: string | null;
  courseId?: string | null;
  creatorId?: string | null;
  message?: string | null;
  email?: string | null;
  currency?: string | null;
  outreachTitle?: string | null;
  outreachMessage?: string | null;
  outreachTarget?: string | null;
  outreachContentId?: string | null;
}

export interface GrantAccessResult {
  success: boolean;
  alreadyProcessed: boolean;
  type: string;
  amountGross: number;
  amountNet: number;
  currency: string;
  itemId?: string | null;
}

/**
 * Validates transaction data and idempotently grants digital content access.
 * Uses reference as the document ID across audit collections to prevent duplicate grants on refresh.
 */
export async function grantAccess(options: GrantAccessOptions): Promise<GrantAccessResult> {
  const { reference, uid, paystackResult } = options;

  if (paystackResult.data.status !== 'success') {
    throw new Error(`Transaction ${reference} is not successful (status: ${paystackResult.data.status})`);
  }

  const metadata = (paystackResult.data.metadata || {}) as Record<string, unknown>;
  const metaStr = (key: string): string =>
    typeof metadata[key] === 'string' ? (metadata[key] as string) : '';

  // C2: Prevent reference replay across different users
  const metaUid = metaStr('uid');
  if (metaUid && uid !== 'anonymous' && metaUid !== uid) {
    throw new Error(`Security validation failed: reference ${reference} was initialized for a different user.`);
  }

  // C2: Trust Paystack for gross amount (converted from kobo) — NEVER trust unverified metadata.amount > amountGross
  const amountKobo = typeof paystackResult.data.amount === 'number' ? paystackResult.data.amount : 0;
  const feesKobo =
    typeof paystackResult.data.fees === 'number' && paystackResult.data.fees >= 0
      ? paystackResult.data.fees
      : 0;
  const amountGross = Math.max(0, amountKobo / 100);
  const netAfterPaystackFees = Math.max(0, (amountKobo - feesKobo) / 100);

  // Only accept metadata.amount if it is <= actual paid amountGross and within plausible gateway fee margin (>= 90% of gross)
  const metaNet = typeof metadata.amount === 'number' ? metadata.amount : null;
  const amountNet =
    metaNet !== null &&
    Number.isFinite(metaNet) &&
    metaNet > 0 &&
    metaNet <= amountGross &&
    metaNet >= amountGross * 0.9
      ? metaNet
      : netAfterPaystackFees;

  const currency = (paystackResult.data.currency || options.currency || 'NGN').toUpperCase();
  const rawCampaignId = typeof metadata.campaignId === 'string' ? metadata.campaignId : undefined;
  // Strictly enforce valid campaign ID (or NL-RGB- prefix) + NGN currency so foreign centimes or forged metadata cannot spoof campaign totals
  const campaignId =
    (rawCampaignId === RAMADAN_CAMPAIGN_ID || reference.startsWith(RAMADAN_REFERENCE_PREFIX)) &&
    currency === 'NGN'
      ? RAMADAN_CAMPAIGN_ID
      : undefined;

  const resolvedType = options.type || metaStr('type') || 'read';
  let resolvedItemId: string | null = null;
  let resolvedCreatorId: string = metaStr('creatorId') || options.creatorId || '';
  let alreadyProcessed = false;

  if (resolvedType === 'tip') {
    const tipRef = adminDb.collection('tips').doc(reference);
    const tipSnap = await tipRef.get();

    if (tipSnap.exists) {
      alreadyProcessed = true;
    } else {
      let email = metaStr('email') || options.email || '';
      if (!email && uid !== 'anonymous') {
        const userDoc = await adminDb.collection('users').doc(uid).get();
        email = userDoc.exists ? userDoc.data()?.email || '' : '';
      }
      if (!email) {
        email = 'anonymous@noorlibrary.com.ng';
      }

      const cleanMessage = (metaStr('message') || options.message || '')
        .trim()
        .slice(0, RAMADAN_MAX_MESSAGE_LENGTH);

      await tipRef.set({
        reference,
        userId: uid,
        email,
        amount: amountGross,
        amountGross,
        amountNet,
        message: cleanMessage,
        ...(campaignId ? { campaignId } : {}),
        currency,
        status: 'success',
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  } else if (resolvedType === 'series') {
    const seriesId = options.seriesId || metaStr('seriesId') || metaStr('itemId');
    if (!seriesId) throw new Error('Missing seriesId for series grant');
    resolvedItemId = seriesId;

    const recordRef = adminDb.collection('user_series').doc(reference);
    const snap = await recordRef.get();

    const seriesDoc = await adminDb.collection('series').doc(seriesId).get();
    if (!seriesDoc.exists) throw new Error(`Series ${seriesId} not found`);
    const seriesPrice = Number(seriesDoc.data()?.price || 0);
    if (seriesPrice > 0 && amountGross + 1 < seriesPrice) {
      throw new Error(
        `Underpayment rejected for series ${seriesId}: paid ${amountGross}, required ${seriesPrice}`
      );
    }
    const seriesCreatorId = seriesDoc.data()?.creatorId || '';
    if (!resolvedCreatorId) resolvedCreatorId = seriesCreatorId;

    if (snap.exists) {
      alreadyProcessed = true;
    } else {
      await adminDb.collection('users').doc(uid).set({
        purchasedSeries: FieldValue.arrayUnion(seriesId),
      }, { merge: true });

      await recordRef.set({
        reference,
        userId: uid,
        seriesId,
        creatorId: seriesCreatorId,
        amount: amountGross,
        amountGross,
        amountNet,
        currency,
        purchasedAt: FieldValue.serverTimestamp(),
      });
    }
  } else if (resolvedType === 'course') {
    const courseId = options.courseId || metaStr('courseId') || metaStr('itemId');
    if (!courseId) throw new Error('Missing courseId for course grant');
    resolvedItemId = courseId;

    const recordRef = adminDb.collection('user_courses').doc(reference);
    const snap = await recordRef.get();

    const courseDoc = await adminDb.collection('courses').doc(courseId).get();
    if (!courseDoc.exists) throw new Error(`Course ${courseId} not found`);
    const courseData = courseDoc.data();
    const coursePrice = Number(courseData?.price || 0);
    if (coursePrice > 0 && amountGross + 1 < coursePrice) {
      throw new Error(
        `Underpayment rejected for course ${courseId}: paid ${amountGross}, required ${coursePrice}`
      );
    }
    const courseCreatorId = courseData?.creatorId || '';
    if (!resolvedCreatorId) resolvedCreatorId = courseCreatorId;

    if (snap.exists) {
      alreadyProcessed = true;
    } else {
      const interval = courseData?.paymentInterval || 'once';

      const userRef = adminDb.collection('users').doc(uid);
      if (interval === 'monthly' || interval === 'yearly') {
        const days = interval === 'monthly' ? 30 : 365;
        const expiresAt = Date.now() + days * 24 * 60 * 60 * 1000;
        await userRef.set(
          {
            subscriptions: {
              [courseId]: expiresAt,
            },
          },
          { merge: true },
        );
      } else {
        await userRef.set({
          enrolledCourses: FieldValue.arrayUnion(courseId),
        }, { merge: true });
      }

      await recordRef.set({
        reference,
        userId: uid,
        courseId,
        creatorId: courseCreatorId,
        amount: amountGross,
        amountGross,
        amountNet,
        currency,
        paymentInterval: interval,
        enrolledAt: FieldValue.serverTimestamp(),
      });
    }
  } else if (resolvedType === 'create_course') {
    const courseId = options.courseId || metaStr('courseId');
    if (!courseId) throw new Error('Missing courseId for create_course payment');
    resolvedItemId = courseId;
    if (!resolvedCreatorId) resolvedCreatorId = uid;

    // ₦3,000 per +100MB storage boost (also backwards compatible with legacy 5k/10k plans)
    const boostMB = (amountGross >= 10000 && amountGross < 12000) 
      ? 100 
      : (amountGross >= 5000 && amountGross < 6000) 
        ? 50 
        : Math.max(100, Math.round((amountGross / 3000) * 100));
    const extraBytes = boostMB * 1024 * 1024;

    const courseRef = adminDb.collection('courses').doc(courseId);
    const courseSnap = await courseRef.get();
    const currentMax = (courseSnap.exists ? courseSnap.data()?.maxContentSize : undefined) || (50 * 1024 * 1024);
    const newMax = currentMax + extraBytes;

    await courseRef.update({
      isPaid: true,
      maxContentSize: newMax,
      paymentStatus: 'paid',
    });
  } else if (resolvedType === 'outreach') {
    const notifRef = adminDb.collection('notifications').doc(reference);
    const notifSnap = await notifRef.get();

    if (notifSnap.exists) {
      alreadyProcessed = true;
    } else {
      const outreachTitle = metaStr('outreachTitle') || options.outreachTitle || 'Important Announcement';
      const outreachMessage = metaStr('outreachMessage') || options.outreachMessage || '';
      const outreachTarget = metaStr('outreachTarget') || options.outreachTarget || 'followers';
      const outreachContentId = metaStr('outreachContentId') || options.outreachContentId || 'followers';

      await notifRef.set({
        id: reference,
        senderId: uid,
        senderName: 'Content Creator',
        title: outreachTitle,
        message: outreachMessage,
        type: 'outreach',
        targetId: outreachTarget === 'followers' ? uid : outreachContentId,
        createdAt: Date.now(),
      });
    }
  } else {
    // Default to book read or download
    const bookId = options.bookId || metaStr('bookId') || metaStr('itemId');
    if (!bookId) throw new Error('Missing bookId for book grant');
    resolvedItemId = bookId;

    const isDownload = resolvedType === 'download';
    const collectionName = isDownload ? 'user_downloads' : 'user_books';
    const recordRef = adminDb.collection(collectionName).doc(reference);
    const snap = await recordRef.get();

    const bookDoc = await adminDb.collection('books').doc(bookId).get();
    if (!bookDoc.exists) throw new Error(`Book ${bookId} not found`);
    const expectedBookPrice = Number(
      isDownload ? bookDoc.data()?.downloadPrice || 0 : bookDoc.data()?.price || 0
    );
    if (expectedBookPrice > 0 && amountGross + 1 < expectedBookPrice) {
      throw new Error(
        `Underpayment rejected for book ${bookId}: paid ${amountGross}, required ${expectedBookPrice}`
      );
    }
    const bookCreatorId = bookDoc.data()?.creatorId || '';
    if (!resolvedCreatorId) resolvedCreatorId = bookCreatorId;

    if (snap.exists) {
      alreadyProcessed = true;
    } else {
      const userRef = adminDb.collection('users').doc(uid);
      const field = isDownload ? 'downloadedBooks' : 'purchasedBooks';

      await userRef.set({
        [field]: FieldValue.arrayUnion(bookId),
      }, { merge: true });

      await recordRef.set({
        reference,
        userId: uid,
        bookId,
        creatorId: bookCreatorId,
        amount: amountGross,
        amountGross,
        amountNet,
        currency,
        purchasedAt: FieldValue.serverTimestamp(),
      });
    }
  }

  // Idempotently record in the central 'transactions' collection
  try {
    const txRef = adminDb.collection('transactions').doc(reference);
    const txSnap = await txRef.get();
    if (!txSnap.exists) {
      await txRef.set({
        reference,
        amount: amountGross,
        amountGross,
        amountNet,
        currency,
        email: metaStr('email') || options.email || '',
        userId: uid,
        creatorId: resolvedCreatorId,
        type: resolvedType,
        itemId: resolvedItemId,
        itemTitle: metaStr('itemTitle') || metaStr('title'),
        ...(campaignId ? { campaignId } : {}),
        status: 'success',
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  } catch (txErr) {
    console.warn(`Non-fatal: failed to record transactions doc for ${reference}:`, txErr);
  }

  return {
    success: true,
    alreadyProcessed,
    type: resolvedType,
    amountGross,
    amountNet,
    currency,
    itemId: resolvedItemId,
  };
}
