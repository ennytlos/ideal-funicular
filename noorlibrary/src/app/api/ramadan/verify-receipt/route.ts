import { NextRequest, NextResponse } from 'next/server';
import { RAMADAN_CAMPAIGN_ID } from '../../../../constants/ramadan';
import { adminDb } from '../../../../lib/firebase-admin';

const SAFE_REF_PATTERN = /^(?:NL-RGB-\d{10,16}-[a-z0-9]{4,12}|noor-[a-z0-9]+-\d{10,16}-[a-z0-9]{4,12})$/i;

export async function GET(request: NextRequest) {
  const ref = (request.nextUrl.searchParams.get('ref') || '').trim();
  if (!ref || ref.length > 64 || !SAFE_REF_PATTERN.test(ref)) {
    return NextResponse.json({ verified: false }, { status: 400 });
  }

  try {
    const docSnap = await adminDb.collection('tips').doc(ref).get();
    if (!docSnap.exists) {
      return NextResponse.json({ verified: false }, { status: 404 });
    }

    const data = docSnap.data()!;
    if (data.status !== 'success' || data.campaignId !== RAMADAN_CAMPAIGN_ID) {
      return NextResponse.json({ verified: false }, { status: 404 });
    }

    const gross = typeof data.amountGross === 'number' ? data.amountGross : Number(data.amount || 0);
    const rawNet = typeof data.amountNet === 'number' ? data.amountNet : gross;
    const amountNet = gross > 0 ? Math.min(Math.max(0, rawNet), gross) : Math.max(0, rawNet);

    return NextResponse.json(
      {
        verified: true,
        reference: ref,
        amountNet,
      },
      {
        headers: {
          'Cache-Control': 'private, no-store',
        },
      },
    );
  } catch (error) {
    console.error('Failed to verify Ramadan receipt reference:', error);
    return NextResponse.json({ verified: false }, { status: 500 });
  }
}
