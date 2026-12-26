import type { Metadata } from 'next';
import RamadanCampaign from './RamadanCampaign';

export const metadata: Metadata = {
  title: 'Ramadan Iftar Gift Box | Noor Library',
  description:
    'Help Noor Library provide 900 Ramadan Iftar gift boxes. Sponsor a box or contribute any amount to our ₦13,500,000 goal.',
};

export default function RamadanPage() {
  return <RamadanCampaign />;
}
