'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { useApp } from '../context/AppContext';
import {
  isAndroidDevice,
  isIosDevice,
  isIosSafari,
  isRunningAsInstalledPwa,
  isWebPushSupported,
  subscribeToWebPush,
  syncExistingWebPushSubscription,
} from '../lib/web-push-client';

const PLAY_STORE_URL =
  'https://play.google.com/store/apps/details?id=com.adepttechnologies.noorlibrary';

const APP_INSTALLED_KEY = 'noor_app_installed';
const INSTALL_DISMISSED_AT_KEY = 'noor_install_dismissed_at';
const PUSH_PROMPT_DISMISSED_AT_KEY = 'noor_push_prompt_dismissed_at';
const DISMISS_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days for "Not now"

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type PromptPlatform = 'android' | 'ios-safari' | 'ios-other' | 'desktop-pwa' | null;

export const OPEN_PWA_INSTALL_EVENT = 'noor:open-pwa-install';

export function triggerPwaInstallPrompt(preferred?: 'ios' | 'android' | 'auto'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(OPEN_PWA_INSTALL_EVENT, { detail: { preferred: preferred || 'auto' } })
  );
}

export default function PwaInstallPrompt() {
  const { user, showToast } = useApp();

  const [installPlatform, setInstallPlatform] = useState<PromptPlatform>(null);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  // iOS PWA / Web Push Opt-In Banner (shown inside installed PWA when permission is still 'default')
  const [showPushBanner, setShowPushBanner] = useState(false);
  const [subscribingPush, setSubscribingPush] = useState(false);

  const markAppInstalled = useCallback(() => {
    try {
      localStorage.setItem(APP_INSTALLED_KEY, 'true');
    } catch {
      // Ignore storage failures
    }
    setShowInstallModal(false);
  }, []);

  const dismissInstallForLater = useCallback(() => {
    try {
      localStorage.setItem(INSTALL_DISMISSED_AT_KEY, String(Date.now()));
    } catch {
      // Ignore storage failures
    }
    setShowInstallModal(false);
  }, []);

  // 1. Sync existing web push subscription whenever auth state resolves
  useEffect(() => {
    if (typeof window === 'undefined') return;
    syncExistingWebPushSubscription(user?.uid).catch(() => null);
  }, [user?.uid]);

  // 2. Determine whether to show the Install Popup OR the iOS PWA Notification Opt-In Banner
  useEffect(() => {
    if (typeof window === 'undefined') return;

    let cancelled = false;
    let showTimer: ReturnType<typeof setTimeout> | null = null;

    const handleAppInstalled = () => {
      markAppInstalled();
    };

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);

      // If this is a desktop/non-Android/non-iOS browser and user hasn't installed or dismissed, offer PWA install
      if (!isAndroidDevice() && !isIosDevice()) {
        try {
          if (localStorage.getItem(APP_INSTALLED_KEY) === 'true') return;
          const dismissedAt = Number(localStorage.getItem(INSTALL_DISMISSED_AT_KEY) || 0);
          if (dismissedAt && Date.now() - dismissedAt < DISMISS_COOLDOWN_MS) return;
        } catch {
          return;
        }
        setInstallPlatform('desktop-pwa');
        setShowInstallModal(true);
      }
    };

    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    const handleManualTrigger = async (evt: Event) => {
      const customEvt = evt as CustomEvent<{ preferred?: 'ios' | 'android' | 'auto' }>;
      const preferred = customEvt.detail?.preferred || 'auto';

      if (isRunningAsInstalledPwa()) {
        showToast('Noor Library is already installed on your device!', 'info');
        return;
      }

      if (preferred === 'android' || (preferred === 'auto' && isAndroidDevice())) {
        setInstallPlatform('android');
        setShowInstallModal(true);
        return;
      }

      // If browser has a native PWA install prompt queued (Chrome/Edge/Desktop), fire it directly!
      if (deferredPrompt && !isIosDevice()) {
        try {
          await deferredPrompt.prompt();
          const choice = await deferredPrompt.userChoice;
          if (choice.outcome === 'accepted') {
            markAppInstalled();
          }
          setDeferredPrompt(null);
          return;
        } catch {
          // Fall through to modal
        }
      }

      if (isIosDevice()) {
        setInstallPlatform(isIosSafari() ? 'ios-safari' : 'ios-other');
      } else if (preferred === 'ios') {
        // Clicking "Get on iOS" from a non-iOS browser still shows the iOS Home Screen instructions
        setInstallPlatform('ios-safari');
      } else {
        setInstallPlatform(deferredPrompt ? 'desktop-pwa' : 'ios-safari');
      }
      setShowInstallModal(true);
    };

    window.addEventListener(OPEN_PWA_INSTALL_EVENT, handleManualTrigger);

    const evaluatePrompt = async () => {
      const runningAsPwa =
        isRunningAsInstalledPwa() || window.location.search.includes('source=pwa');

      // If user opened the installed PWA, permanently mark as installed so they NEVER see the install popup again
      if (runningAsPwa) {
        try {
          localStorage.setItem(APP_INSTALLED_KEY, 'true');
        } catch {
          // Ignore
        }

        // Inside the installed PWA (especially iOS 16.4+), offer push notifications if not yet granted/dismissed
        if (
          isWebPushSupported() &&
          Notification.permission === 'default' &&
          Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY)
        ) {
          let pushDismissedRecently = false;
          try {
            const dAt = Number(localStorage.getItem(PUSH_PROMPT_DISMISSED_AT_KEY) || 0);
            if (dAt && Date.now() - dAt < DISMISS_COOLDOWN_MS) {
              pushDismissedRecently = true;
            }
          } catch {
            // Ignore
          }
          if (!pushDismissedRecently && !cancelled) {
            showTimer = setTimeout(() => {
              if (!cancelled) setShowPushBanner(true);
            }, 1800);
          }
        }
        return;
      }

      // Check persisted "already installed" flag — never nag installed users visiting web again
      try {
        if (localStorage.getItem(APP_INSTALLED_KEY) === 'true') {
          return;
        }
        const dismissedAt = Number(localStorage.getItem(INSTALL_DISMISSED_AT_KEY) || 0);
        if (dismissedAt && Date.now() - dismissedAt < DISMISS_COOLDOWN_MS) {
          return;
        }
      } catch {
        // Ignore storage errors
      }

      // Chrome on Android can natively detect if our Google Play app or PWA is already installed
      try {
        const navWithRelated = navigator as Navigator & {
          getInstalledRelatedApps?: () => Promise<Array<{ id?: string; platform?: string; url?: string }>>;
        };
        if (typeof navWithRelated.getInstalledRelatedApps === 'function') {
          const relatedApps = await navWithRelated.getInstalledRelatedApps();
          if (relatedApps && relatedApps.length > 0) {
            try {
              localStorage.setItem(APP_INSTALLED_KEY, 'true');
            } catch {
              // Ignore
            }
            return;
          }
        }
      } catch {
        // Ignore unsupported browser errors
      }

      if (cancelled) return;

      if (isAndroidDevice()) {
        setInstallPlatform('android');
        showTimer = setTimeout(() => {
          if (!cancelled) setShowInstallModal(true);
        }, 1200);
      } else if (isIosDevice()) {
        setInstallPlatform(isIosSafari() ? 'ios-safari' : 'ios-other');
        showTimer = setTimeout(() => {
          if (!cancelled) setShowInstallModal(true);
        }, 1200);
      }
    };

    evaluatePrompt();

    return () => {
      cancelled = true;
      if (showTimer) clearTimeout(showTimer);
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener(OPEN_PWA_INSTALL_EVENT, handleManualTrigger);
    };
  }, [markAppInstalled, deferredPrompt, showToast]);

  const handleAndroidDownload = () => {
    // Mark installed/acted so returning web visits won't keep re-prompting
    markAppInstalled();
    window.open(PLAY_STORE_URL, '_blank', 'noopener,noreferrer');
  };

  const handleDesktopInstall = async () => {
    if (!deferredPrompt) return;
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        markAppInstalled();
      } else {
        dismissInstallForLater();
      }
    } catch {
      dismissInstallForLater();
    } finally {
      setDeferredPrompt(null);
    }
  };

  const handleEnablePush = async () => {
    setSubscribingPush(true);
    try {
      const result = await subscribeToWebPush(user?.uid);
      if (result.subscribed) {
        setShowPushBanner(false);
        showToast('Notifications enabled! You will now receive Noor Library alerts on this device.', 'success');
      } else {
        showToast(result.reason || 'Could not enable notifications right now.', 'warning');
        if (result.permission === 'denied') {
          setShowPushBanner(false);
        }
      }
    } catch {
      showToast('Failed to enable notifications. Please try again.', 'error');
    } finally {
      setSubscribingPush(false);
    }
  };

  const handleDismissPushBanner = () => {
    try {
      localStorage.setItem(PUSH_PROMPT_DISMISSED_AT_KEY, String(Date.now()));
    } catch {
      // Ignore
    }
    setShowPushBanner(false);
  };

  return (
    <>
      {/* 1. Smart Install Popup (Android -> Google Play, iOS -> Home Screen PWA, Desktop -> PWA) */}
      {showInstallModal && installPlatform && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="noor-install-title"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            backgroundColor: 'rgba(6, 10, 20, 0.72)',
            backdropFilter: 'blur(8px)',
            WebkitBackdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
            padding: '1rem',
          }}
          onClick={dismissInstallForLater}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '430px',
              background: 'linear-gradient(160deg, #111827 0%, #0b0f19 100%)',
              border: '1px solid rgba(212, 175, 55, 0.35)',
              borderRadius: '22px',
              padding: '1.4rem',
              color: '#f8fafc',
              boxShadow: '0 24px 60px rgba(0, 0, 0, 0.55)',
              marginBottom: 'env(safe-area-inset-bottom, 0px)',
            }}
          >
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.9rem', marginBottom: '0.9rem' }}>
              <img
                src="/icons/icon-192x192.png"
                alt="Noor Library"
                width={56}
                height={56}
                style={{
                  borderRadius: '14px',
                  border: '1px solid rgba(212, 175, 55, 0.45)',
                  flexShrink: 0,
                }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    textTransform: 'uppercase',
                    color: '#d4af37',
                    marginBottom: '0.15rem',
                  }}
                >
                  {installPlatform === 'android'
                    ? 'Noor Library for Android'
                    : installPlatform === 'desktop-pwa'
                      ? 'Install Noor Library App'
                      : 'Noor Library for iPhone & iPad'}
                </div>
                <h2
                  id="noor-install-title"
                  style={{
                    margin: 0,
                    fontSize: '1.15rem',
                    fontWeight: 800,
                    color: '#ffffff',
                    lineHeight: 1.25,
                  }}
                >
                  {installPlatform === 'android'
                    ? 'Get the Noor Library App'
                    : 'Install Noor Library on Your Home Screen'}
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close install prompt"
                onClick={dismissInstallForLater}
                style={{
                  background: 'rgba(255, 255, 255, 0.08)',
                  border: 'none',
                  color: '#cbd5e1',
                  width: '32px',
                  height: '32px',
                  borderRadius: '999px',
                  cursor: 'pointer',
                  fontSize: '1rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                ✕
              </button>
            </div>

            {/* Body by Platform */}
            {installPlatform === 'android' && (
              <>
                <p style={{ margin: '0 0 1rem 0', fontSize: '0.88rem', lineHeight: 1.55, color: '#cbd5e1' }}>
                  Enjoy the full native experience with offline Holy Quran &amp; Mushaf reader, daily Adhkar, Solat prayer alarms, and instant notifications.
                </p>
                <button
                  type="button"
                  onClick={handleAndroidDownload}
                  style={{
                    width: '100%',
                    padding: '0.85rem 1rem',
                    borderRadius: '12px',
                    border: 'none',
                    background: 'linear-gradient(135deg, #dc2626 0%, #b91c1c 100%)',
                    color: '#ffffff',
                    fontWeight: 700,
                    fontSize: '0.95rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '0.5rem',
                    boxShadow: '0 8px 20px rgba(220, 38, 38, 0.35)',
                  }}
                >
                  <span>▶</span>
                  <span>Download on Google Play</span>
                </button>
              </>
            )}

            {installPlatform === 'ios-safari' && (
              <>
                <p style={{ margin: '0 0 0.85rem 0', fontSize: '0.87rem', lineHeight: 1.5, color: '#cbd5e1' }}>
                  Add Noor Library to your iPhone or iPad Home Screen for full-screen reading, faster loading, and <strong style={{ color: '#f8fafc' }}>push notifications</strong>.
                </p>
                <div
                  style={{
                    background: 'rgba(255, 255, 255, 0.05)',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    borderRadius: '14px',
                    padding: '0.85rem 1rem',
                    marginBottom: '1rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.65rem',
                    fontSize: '0.85rem',
                    color: '#e2e8f0',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                    <span
                      style={{
                        width: '24px',
                        height: '24px',
                        borderRadius: '999px',
                        background: 'rgba(212, 175, 55, 0.2)',
                        color: '#d4af37',
                        fontWeight: 800,
                        fontSize: '0.78rem',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      1
                    </span>
                    <span>
                      Tap the <strong style={{ color: '#ffffff' }}>Share</strong> button{' '}
                      <span
                        aria-hidden="true"
                        style={{
                          display: 'inline-block',
                          padding: '0 6px',
                          borderRadius: '6px',
                          background: 'rgba(56, 189, 248, 0.18)',
                          color: '#38bdf8',
                          fontWeight: 700,
                        }}
                      >
                        ↑
                      </span>{' '}
                      at the bottom of Safari.
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                    <span
                      style={{
                        width: '24px',
                        height: '24px',
                        borderRadius: '999px',
                        background: 'rgba(212, 175, 55, 0.2)',
                        color: '#d4af37',
                        fontWeight: 800,
                        fontSize: '0.78rem',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      2
                    </span>
                    <span>
                      Scroll down and tap <strong style={{ color: '#ffffff' }}>Add to Home Screen</strong>, then tap <strong style={{ color: '#ffffff' }}>Add</strong>.
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                    <span
                      style={{
                        width: '24px',
                        height: '24px',
                        borderRadius: '999px',
                        background: 'rgba(16, 185, 129, 0.2)',
                        color: '#34d399',
                        fontWeight: 800,
                        fontSize: '0.78rem',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      3
                    </span>
                    <span>
                      Open <strong style={{ color: '#ffffff' }}>Noor Library</strong> from your Home Screen to turn on notifications.
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={markAppInstalled}
                  style={{
                    width: '100%',
                    padding: '0.8rem 1rem',
                    borderRadius: '12px',
                    border: 'none',
                    background: 'linear-gradient(135deg, #d4af37 0%, #b8911f 100%)',
                    color: '#0b0f19',
                    fontWeight: 800,
                    fontSize: '0.92rem',
                    cursor: 'pointer',
                  }}
                >
                  Got It — I&apos;ve Added It
                </button>
              </>
            )}

            {installPlatform === 'ios-other' && (
              <>
                <p style={{ margin: '0 0 1rem 0', fontSize: '0.87rem', lineHeight: 1.55, color: '#cbd5e1' }}>
                  To install Noor Library as an app on iPhone/iPad and receive push notifications, open{' '}
                  <strong style={{ color: '#ffffff' }}>noorlibrary.com.ng</strong> in <strong style={{ color: '#38bdf8' }}>Safari</strong>, tap{' '}
                  <strong style={{ color: '#ffffff' }}>Share (↑)</strong>, and select <strong style={{ color: '#ffffff' }}>Add to Home Screen</strong>.
                </p>
                <button
                  type="button"
                  onClick={markAppInstalled}
                  style={{
                    width: '100%',
                    padding: '0.8rem 1rem',
                    borderRadius: '12px',
                    border: 'none',
                    background: 'linear-gradient(135deg, #d4af37 0%, #b8911f 100%)',
                    color: '#0b0f19',
                    fontWeight: 800,
                    fontSize: '0.92rem',
                    cursor: 'pointer',
                  }}
                >
                  Okay, Got It
                </button>
              </>
            )}

            {installPlatform === 'desktop-pwa' && (
              <>
                <p style={{ margin: '0 0 1rem 0', fontSize: '0.88rem', lineHeight: 1.55, color: '#cbd5e1' }}>
                  Install Noor Library on your device for instant access, offline book reading, and real-time notifications.
                </p>
                <button
                  type="button"
                  onClick={handleDesktopInstall}
                  style={{
                    width: '100%',
                    padding: '0.85rem 1rem',
                    borderRadius: '12px',
                    border: 'none',
                    background: 'linear-gradient(135deg, #dc2626 0%, #b91c1c 100%)',
                    color: '#ffffff',
                    fontWeight: 700,
                    fontSize: '0.95rem',
                    cursor: 'pointer',
                  }}
                >
                  Install Noor Library App
                </button>
              </>
            )}

            {/* Footer Actions */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginTop: '0.8rem',
                paddingTop: '0.65rem',
                borderTop: '1px solid rgba(255, 255, 255, 0.08)',
                gap: '0.5rem',
              }}
            >
              <button
                type="button"
                onClick={markAppInstalled}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#94a3b8',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                  padding: '0.25rem 0',
                }}
              >
                Already installed
              </button>
              <button
                type="button"
                onClick={dismissInstallForLater}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#cbd5e1',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  padding: '0.25rem 0',
                }}
              >
                Continue in browser
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Push Notification Opt-In Banner (shown inside installed iOS/Web PWA) */}
      {showPushBanner && !showInstallModal && (
        <div
          role="region"
          aria-label="Enable notifications"
          style={{
            position: 'fixed',
            bottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))',
            left: '50%',
            transform: 'translateX(-50%)',
            width: 'calc(100% - 2rem)',
            maxWidth: '430px',
            zIndex: 9998,
            background: 'linear-gradient(160deg, #111827 0%, #0b0f19 100%)',
            border: '1px solid rgba(212, 175, 55, 0.4)',
            borderRadius: '18px',
            padding: '1rem 1.1rem',
            color: '#f8fafc',
            boxShadow: '0 16px 40px rgba(0, 0, 0, 0.5)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.75rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem' }}>
            <span style={{ fontSize: '1.4rem', lineHeight: 1 }} aria-hidden="true">
              🔔
            </span>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: '0.93rem', color: '#ffffff' }}>
                Enable Noor Library Notifications
              </div>
              <div style={{ fontSize: '0.8rem', color: '#cbd5e1', marginTop: '0.2rem', lineHeight: 1.45 }}>
                Receive daily Islamic reminders, new book releases, and announcements right on your device.
              </div>
            </div>
            <button
              type="button"
              aria-label="Dismiss notification prompt"
              onClick={handleDismissPushBanner}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#94a3b8',
                cursor: 'pointer',
                fontSize: '0.95rem',
                padding: '0.15rem',
              }}
            >
              ✕
            </button>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button
              type="button"
              disabled={subscribingPush}
              onClick={handleEnablePush}
              style={{
                flex: 1,
                padding: '0.68rem 0.9rem',
                borderRadius: '10px',
                border: 'none',
                background: 'linear-gradient(135deg, #dc2626 0%, #b91c1c 100%)',
                color: '#ffffff',
                fontWeight: 700,
                fontSize: '0.85rem',
                cursor: subscribingPush ? 'wait' : 'pointer',
                opacity: subscribingPush ? 0.7 : 1,
              }}
            >
              {subscribingPush ? 'Enabling...' : 'Enable Notifications'}
            </button>
            <button
              type="button"
              onClick={handleDismissPushBanner}
              style={{
                padding: '0.68rem 0.85rem',
                borderRadius: '10px',
                border: '1px solid rgba(255, 255, 255, 0.14)',
                background: 'transparent',
                color: '#cbd5e1',
                fontWeight: 600,
                fontSize: '0.82rem',
                cursor: 'pointer',
              }}
            >
              Not now
            </button>
          </div>
        </div>
      )}
    </>
  );
}
