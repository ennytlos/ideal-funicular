'use client';

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import {
  RAMADAN_BENEFICIARY_TARGET,
  RAMADAN_BOX_AMOUNT,
  RAMADAN_CAMPAIGN_ID,
  RAMADAN_MAX_CONTRIBUTION,
  RAMADAN_MAX_MESSAGE_LENGTH,
  RAMADAN_MIN_CONTRIBUTION,
  RAMADAN_START_AT,
  RAMADAN_TARGET_AMOUNT,
} from '../../constants/ramadan';
import styles from './RamadanCampaign.module.css';

const CURRENCY = 'NGN';
const QUICK_AMOUNTS = [RAMADAN_BOX_AMOUNT, RAMADAN_BOX_AMOUNT * 2, 5000, 2500];
const BOX_ITEMS = ['Rice', 'Beans', 'Semo', 'Garri', 'Milk', 'Milo', 'Oil', 'Dates', 'Tomato'];
const formatNaira = (amount: number) =>
  `₦${Math.round(amount).toLocaleString('en-NG')}`;

type CampaignStats = {
  totalRaised: number;
  contributionCount: number;
};

type VerifiedReceipt = {
  verified: boolean;
  reference?: string;
  amountNet?: number;
};

function formatCountdown(milliseconds: number) {
  if (milliseconds <= 0) return 'Ramadan is here';
  const days = Math.floor(milliseconds / 86_400_000);
  const hours = Math.floor((milliseconds % 86_400_000) / 3_600_000);
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((milliseconds % 60_000) / 1000);
  return `${days}d ${hours}h ${minutes}m ${seconds}s`;
}

export default function RamadanCampaign() {
  const { user } = useApp();
  const [amount, setAmount] = useState(RAMADAN_BOX_AMOUNT);
  const [customAmount, setCustomAmount] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [stats, setStats] = useState<CampaignStats | null>(null);
  const [statsError, setStatsError] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [paymentSuccess, setPaymentSuccess] = useState(false);
  const [successAmount, setSuccessAmount] = useState(0);
  const [verifiedReference, setVerifiedReference] = useState('');
  const [verifyingReceipt, setVerifyingReceipt] = useState(false);
  const [paymentError, setPaymentError] = useState('');
  const [countdown, setCountdown] = useState('...');
  const [isBoxModalOpen, setIsBoxModalOpen] = useState(false);
  const boxDetailsButtonRef = useRef<HTMLButtonElement>(null);
  const modalCloseButtonRef = useRef<HTMLButtonElement>(null);

  const fetchStats = useCallback(async () => {
    try {
      const response = await fetch('/api/ramadan/stats');
      if (!response.ok) throw new Error('Could not load campaign progress.');
      const data = (await response.json()) as CampaignStats;
      setStats(data);
      setStatsError('');
    } catch (error) {
      setStatsError(error instanceof Error ? error.message : 'Could not load campaign progress.');
    }
  }, []);

  useEffect(() => {
    const preventContextMenu = (event: MouseEvent) => event.preventDefault();
    const preventDevToolsShortcuts = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      const isDevToolsShortcut =
        key === 'f12' ||
        ((event.ctrlKey || event.metaKey) && event.shiftKey && ['i', 'j', 'c', 'k'].includes(key)) ||
        (event.metaKey && event.altKey && ['i', 'j', 'c', 'u'].includes(key)) ||
        ((event.ctrlKey || event.metaKey) && ['u', 's', 'p'].includes(key));

      if (isDevToolsShortcut) event.preventDefault();
    };

    document.addEventListener('contextmenu', preventContextMenu);
    window.addEventListener('keydown', preventDevToolsShortcuts);
    return () => {
      document.removeEventListener('contextmenu', preventContextMenu);
      window.removeEventListener('keydown', preventDevToolsShortcuts);
    };
  }, []);

  useEffect(() => {
    if (!isBoxModalOpen) return;

    const boxDetailsButton = boxDetailsButtonRef.current;
    const modalCloseButton = modalCloseButtonRef.current;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsBoxModalOpen(false);
      } else if (event.key === 'Tab') {
        event.preventDefault();
        modalCloseButtonRef.current?.focus();
      }
    };

    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    modalCloseButton?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closeOnEscape);
      boxDetailsButton?.focus();
    };
  }, [isBoxModalOpen]);

  // Verify post-payment callback against server-side Firestore receipt so URL params cannot be spoofed
  useEffect(() => {
    let cancelled = false;
    const timeout = window.setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      const paymentStatus = params.get('payment');
      const ref = (params.get('ref') || '').trim();

      if (params.has('payment') || params.has('ref') || params.has('amount')) {
        window.history.replaceState({}, '', window.location.pathname);
      }

      if (paymentStatus === 'failed') {
        setPaymentError('Your payment was not completed. Please try again.');
        return;
      }
      if (paymentStatus === 'error') {
        setPaymentError('We could not verify your payment. Please contact us if you were charged.');
        return;
      }

      if (paymentStatus === 'success') {
        if (!ref) {
          setPaymentError('Missing payment reference. If you were charged, your contribution will still appear once confirmed by Paystack.');
          return;
        }

        setVerifyingReceipt(true);
        fetch(`/api/ramadan/verify-receipt?ref=${encodeURIComponent(ref)}`, { cache: 'no-store' })
          .then(async (res) => {
            const data = (await res.json().catch(() => ({ verified: false }))) as VerifiedReceipt;
            if (cancelled) return;
            if (res.ok && data.verified && typeof data.amountNet === 'number') {
              setPaymentSuccess(true);
              setSuccessAmount(data.amountNet);
              setVerifiedReference(data.reference || ref);
              void fetchStats();
            } else {
              setPaymentError('We could not find a verified receipt for that reference.');
            }
          })
          .catch(() => {
            if (!cancelled) {
              setPaymentError('Could not confirm payment receipt right now. Please refresh in a moment.');
            }
          })
          .finally(() => {
            if (!cancelled) setVerifyingReceipt(false);
          });
      }
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [fetchStats]);

  useEffect(() => {
    const initial = window.setTimeout(() => {
      void fetchStats();
    }, 0);
    const interval = window.setInterval(() => {
      void fetchStats();
    }, 60_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, [fetchStats]);

  useEffect(() => {
    const updateCountdown = () => setCountdown(formatCountdown(RAMADAN_START_AT - Date.now()));
    updateCountdown();
    const interval = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(interval);
  }, []);

  const handleCustomAmountChange = (value: string) => {
    const digitsOnly = value.replace(/[^\d]/g, '');
    setCustomAmount(digitsOnly);
    const parsedAmount = Number(digitsOnly);
    setAmount(Number.isSafeInteger(parsedAmount) && parsedAmount > 0 ? parsedAmount : 0);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPaymentError('');

    if (
      !Number.isSafeInteger(amount) ||
      amount < RAMADAN_MIN_CONTRIBUTION ||
      amount > RAMADAN_MAX_CONTRIBUTION
    ) {
      setPaymentError(
        `Please enter an amount between ${formatNaira(RAMADAN_MIN_CONTRIBUTION)} and ${formatNaira(RAMADAN_MAX_CONTRIBUTION)}.`
      );
      return;
    }

    const donorEmail = (user?.email || email).trim();
    if (!donorEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(donorEmail)) {
      setPaymentError('Enter a valid email address so Paystack can send your receipt.');
      return;
    }

    setIsProcessing(true);
    try {
      const response = await fetch('/api/payment/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'tip',
          campaignId: RAMADAN_CAMPAIGN_ID,
          amount,
          message: message.trim().slice(0, RAMADAN_MAX_MESSAGE_LENGTH),
          email: donorEmail,
          currency: CURRENCY,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.url) {
        throw new Error(data.error || 'Payment initialization failed. Please try again.');
      }
      window.location.assign(data.url);
    } catch (error) {
      setPaymentError(error instanceof Error ? error.message : 'Payment initialization failed. Please try again.');
      setIsProcessing(false);
    }
  };

  const totalRaised = stats?.totalRaised ?? 0;
  const remaining = Math.max(0, RAMADAN_TARGET_AMOUNT - totalRaised);
  const progress = Math.min(100, (totalRaised / RAMADAN_TARGET_AMOUNT) * 100);
  const fundedBoxes = Math.min(RAMADAN_BENEFICIARY_TARGET, Math.floor(totalRaised / RAMADAN_BOX_AMOUNT));

  const isAmountOutOfBounds =
    amount < RAMADAN_MIN_CONTRIBUTION || amount > RAMADAN_MAX_CONTRIBUTION;

  return (
    <div className={styles.page}>
      <div className={styles.content}>
        <section className={styles.hero}>
          <span className={styles.eyebrow}>Noor Library · Ramadan Giving</span>
          <h1>
            Lend Allah a <span>beautiful loan.</span>
          </h1>
          <p className={styles.heroText}>
            One beautiful mission. 900 people to reach. Help us share a nourishing Iftar gift box with someone each day of Ramadan.
          </p>
        </section>

        <section className={styles.stats} aria-label="Campaign summary">
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Raised so far</span>
            <strong className={`${styles.statValue} ${styles.raised}`}>
              {stats ? formatNaira(totalRaised) : 'Loading...'}
            </strong>
          </div>
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Still needed</span>
            <strong className={styles.statValue}>
              {stats ? formatNaira(remaining) : 'Loading...'}
            </strong>
          </div>
          <div className={styles.statCard}>
            <span className={styles.statLabel}>Gift boxes funded</span>
            <strong className={styles.statValue}>
              {stats ? `${fundedBoxes} / ${RAMADAN_BENEFICIARY_TARGET}` : 'Loading...'}
            </strong>
          </div>
        </section>

        <section className={styles.panel} aria-labelledby="progress-title">
          <h2 id="progress-title">Together, we can reach 900 people</h2>
          <p className={styles.helperText}>
            Our goal is {formatNaira(RAMADAN_TARGET_AMOUNT)}. Each gift box provides {formatNaira(RAMADAN_BOX_AMOUNT)} worth of food.
          </p>
          <div className={styles.progressMeta}>
            <span>{stats ? `${progress.toFixed(1)}% of our goal` : 'Loading campaign progress'}</span>
            <span>{formatNaira(RAMADAN_TARGET_AMOUNT)}</span>
          </div>
          <div
            className={styles.progressTrack}
            role="progressbar"
            aria-label="Fundraising goal progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress)}
          >
            <div className={styles.progressBar} style={{ width: `${progress}%` }} />
          </div>
          {statsError && <p className={styles.errorMessage} role="status">{statsError}</p>}
          <p className={styles.helperText}>
            {stats ? `${stats.contributionCount} contribution${stats.contributionCount === 1 ? '' : 's'} received.` : 'Progress updates as verified contributions come in.'}
          </p>
        </section>

        <div className={styles.donationGrid}>
          <section className={styles.panel} aria-labelledby="donate-title">
            <h2 id="donate-title">Sponsor an Iftar</h2>
            <p className={styles.helperText}>
              Sponsor one box, several boxes, or contribute any amount ({formatNaira(RAMADAN_MIN_CONTRIBUTION)} – {formatNaira(RAMADAN_MAX_CONTRIBUTION)} per transaction). Secure payments are processed by Paystack.
            </p>
            <form onSubmit={handleSubmit}>
              {!user && (
                <div className="form-group" style={{ marginTop: '1.2rem' }}>
                  <label className="form-label" htmlFor="ramadan-email">Email for your receipt</label>
                  <input
                    id="ramadan-email"
                    className="form-input"
                    type="email"
                    autoComplete="email"
                    maxLength={254}
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="name@example.com"
                  />
                </div>
              )}
              <div className={styles.givingOptions} aria-label="Suggested donation amounts">
                {QUICK_AMOUNTS.map((quickAmount) => (
                  <button
                    key={quickAmount}
                    type="button"
                    className={`${styles.givingOption} ${amount === quickAmount && !customAmount ? styles.givingOptionActive : ''}`}
                    aria-pressed={amount === quickAmount && !customAmount}
                    onClick={() => {
                      setAmount(quickAmount);
                      setCustomAmount('');
                    }}
                  >
                    {formatNaira(quickAmount)}
                  </button>
                ))}
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="ramadan-amount">
                  Or enter custom amount ({formatNaira(RAMADAN_MIN_CONTRIBUTION)} – {formatNaira(RAMADAN_MAX_CONTRIBUTION)})
                </label>
                <input
                  id="ramadan-amount"
                  className="form-input"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={customAmount}
                  onChange={(event) => handleCustomAmountChange(event.target.value)}
                  placeholder={`e.g. ${RAMADAN_BOX_AMOUNT}`}
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="ramadan-message">Message (optional)</label>
                <textarea
                  id="ramadan-message"
                  className="form-input"
                  rows={3}
                  maxLength={RAMADAN_MAX_MESSAGE_LENGTH}
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder="Leave a message of support..."
                  style={{ resize: 'vertical' }}
                />
              </div>
              {verifyingReceipt && (
                <p className={styles.helperText} role="status">
                  Verifying your contribution receipt with Noor Library...
                </p>
              )}
              {paymentSuccess && (
                <p className={styles.successMessage} role="status">
                  JazakAllah khair! Your verified contribution of {formatNaira(successAmount)} has been received
                  {verifiedReference ? ` (Ref: ${verifiedReference})` : ''}. May Allah reward your generosity.
                </p>
              )}
              {paymentError && <p className={styles.errorMessage} role="alert">{paymentError}</p>}
              <button
                className={styles.donateButton}
                type="submit"
                disabled={isProcessing || isAmountOutOfBounds}
              >
                {isProcessing
                  ? 'Redirecting to Paystack...'
                  : isAmountOutOfBounds
                    ? `Enter ${formatNaira(RAMADAN_MIN_CONTRIBUTION)} – ${formatNaira(RAMADAN_MAX_CONTRIBUTION)}`
                    : `Contribute ${formatNaira(amount)}`}
              </button>
            </form>
          </section>

          <section className={styles.panel} aria-labelledby="mission-title">
            <h2 id="mission-title">One box. One person. One beautiful mission.</h2>
            <ul className={styles.campaignDetails}>
              <li><span aria-hidden="true">🌙</span><span>30 beneficiaries every day</span></li>
              <li><span aria-hidden="true">🌙</span><span>30 days of giving</span></li>
              <li>
                <span aria-hidden="true">🌙</span>
                <span>
                  <button
                    ref={boxDetailsButtonRef}
                    className={styles.boxDetailsButton}
                    type="button"
                    onClick={() => setIsBoxModalOpen(true)}
                    aria-haspopup="dialog"
                  >
                    View the gift box
                  </button>
                  {' '}{formatNaira(RAMADAN_BOX_AMOUNT)} worth of food in each gift box
                </span>
              </li>
              <li><span aria-hidden="true">🌙</span><span>900 people to reach</span></li>
            </ul>
            <p className={styles.helperText}>
              We welcome individuals, families, businesses, and organisations. Your generosity could be someone&apos;s answered prayer. ❤️
            </p>
            <button className={styles.registerButton} type="button" disabled>
              Register to get a box
              <span className={styles.countdown}>Registration opens around Ramadan · {countdown}</span>
            </button>
            <p className={styles.helperText}>
              Ramadan is expected around February 8, 2027; the date depends on the moon sighting. Box registration details will be announced here.
            </p>
          </section>
        </div>
      </div>
      {isBoxModalOpen && (
        <div
          className={styles.modalBackdrop}
          onClick={() => setIsBoxModalOpen(false)}
        >
          <section
            className={styles.boxModal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="box-modal-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <div>
                <span className={styles.eyebrow}>A gift of care</span>
                <h2 id="box-modal-title">Inside the Iftar gift box</h2>
              </div>
              <button
                ref={modalCloseButtonRef}
                className={styles.modalClose}
                type="button"
                aria-label="Close gift box details"
                onClick={() => setIsBoxModalOpen(false)}
              >
                ×
              </button>
            </div>
            <p className={styles.modalIntro}>
              Each ₦15,000 box is thoughtfully packed with essential food items for Ramadan.
            </p>
            <div className={styles.modalContent}>
              <div className={styles.boxIllustration} role="img" aria-label="Illustration of a Ramadan Iftar gift box">
                <div className={styles.boxLid} />
                <div className={styles.boxBody}>
                  <div className={styles.boxRibbon} />
                  <span>IFTAR</span>
                  <small>RAMADAN GIFT BOX</small>
                </div>
              </div>
              <ul className={styles.itemsList}>
                {BOX_ITEMS.map((item) => (
                  <li key={item}><span aria-hidden="true">✦</span>{item}</li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
