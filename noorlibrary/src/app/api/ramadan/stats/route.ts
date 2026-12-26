import { NextResponse } from 'next/server';
import { RAMADAN_CAMPAIGN_ID } from '../../../../constants/ramadan';
import { adminDb } from '../../../../lib/firebase-admin';

// Edge-cached (15s fresh + 45s stale-while-revalidate) so traffic spikes or bots cannot flood Firestore reads
export async function GET() {
  try {
    const donations = await adminDb
      .collection('tips')
      .where('campaignId', '==', RAMADAN_CAMPAIGN_ID)
      .get();
    const successfulDonations = donations.docs.filter((doc) => doc.data().status === 'success');
    const totalRaised = successfulDonations.reduce((total, doc) => {
      const donation = doc.data();
      const gross = typeof donation.amountGross === 'number'
        ? donation.amountGross
        : typeof donation.amount === 'number'
          ? donation.amount
          : 0;
      const rawNet = typeof donation.amountNet === 'number' ? donation.amountNet : gross;
      // Defensive clamp: never count more than actual gross paid on any single record
      const safeNet = gross > 0 ? Math.min(Math.max(0, rawNet), gross) : Math.max(0, rawNet);
      return total + safeNet;
    }, 0);

    return NextResponse.json(
      { totalRaised, contributionCount: successfulDonations.length },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=45',
          'CDN-Cache-Control': 'public, s-maxage=15, stale-while-revalidate=45',
        },
      },
    );
  } catch (error) {
    console.error('Failed to load Ramadan campaign progress:', error);
    return NextResponse.json({ error: 'Unable to load campaign progress.' }, { status: 500 });
  }
}
