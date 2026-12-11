import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Image,
  Linking,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import axios from 'axios';
import { Colors } from '../constants/Colors';
import { useAuth } from '../contexts/AuthContext';

type AdPlacement =
  | 'member_home'
  | 'member_claims'
  | 'member_payments'
  | 'member_alerts'
  | 'member_community'
  | 'member_club'
  | 'treasurer_dashboard'
  | 'treasurer_contributions'
  | 'treasurer_reports'
  | 'treasurer_members'
  | 'treasurer_claims';

interface DeliveredAd {
  id: string;
  headline: string;
  body: string;
  creative_type: 'image' | 'text';
  creative_url?: string | null;
  advertiser_name?: string;
  placement: AdPlacement;
  cta_label?: string | null;
  cta_url?: string | null;
  is_sample?: boolean;
}

interface AdBannerProps {
  placement: AdPlacement;
  size?: 'banner' | 'largeBanner' | 'mediumRectangle';
  style?: any;
  fullWidth?: boolean;
  terracotta?: boolean;
  charcoal?: boolean;
}

const API_URL = process.env.EXPO_PUBLIC_BACKEND_URL;

const makeEventId = () =>
  `ad-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;

export const AdBanner: React.FC<AdBannerProps> = ({
  placement,
  size = 'banner',
  style,
  fullWidth = false,
  terracotta = false,
  charcoal = false,
}) => {
  const { token } = useAuth();
  const [ad, setAd] = useState<DeliveredAd | null>(null);
  const [loading, setLoading] = useState(true);
  const impressionSent = useRef<string | null>(null);

  useEffect(() => {
    let active = true;

    const loadAd = async () => {
      if (!token || !API_URL) {
        if (active) {
          setAd(null);
          setLoading(false);
        }
        return;
      }

      setLoading(true);
      try {
        const response = await axios.get(
          `${API_URL}/api/advertising/delivery`,
          {
            params: { placement },
            headers: { Authorization: `Bearer ${token}` },
            timeout: 12000,
          },
        );
        if (active) {
          const delivered = response.data?.ad as DeliveredAd | null;
          setAd(
            delivered &&
            delivered.placement === placement &&
            ['image', 'text'].includes(delivered.creative_type)
              ? delivered
              : null,
          );
          impressionSent.current = null;
        }
      } catch (error: any) {
        if (active) {
          setAd(null);
          console.warn(
            '[Advertising] Could not load campaign:',
            error.response?.data?.detail || error.message,
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadAd();
    return () => {
      active = false;
    };
  }, [placement, token]);

  const recordEvent = async (
    campaign: DeliveredAd,
    eventType: 'impression' | 'click',
  ) => {
    if (!token || !API_URL) return;

    // Keep one ID across attempts so a timeout/retry cannot create
    // a second impression or click for the same interaction.
    const eventId = makeEventId();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await axios.post(
          `${API_URL}/api/advertising/events`,
          {
            campaign_id: campaign.id,
            event_id: eventId,
            event_type: eventType,
            placement,
          },
          {
            headers: { Authorization: `Bearer ${token}` },
            timeout: 10000,
          },
        );

        return;
      } catch (error: any) {
        const status = error.response?.status;
        const retryable = !status || status >= 500;

        if (attempt === 0 && retryable) {
          await new Promise(resolve => setTimeout(resolve, 500));
          continue;
        }

        console.warn(
          `[Advertising] ${eventType} event was not recorded:`,
          error.response?.data?.detail || error.message,
        );
        return;
      }
    }
  };

  useEffect(() => {
    if (!ad || impressionSent.current === ad.id) return;
    impressionSent.current = ad.id;
    void recordEvent(ad, 'impression');
  }, [ad?.id, token, placement]);

  const handleAdPress = async () => {
    if (!ad) return;
    void recordEvent(ad, 'click');

    // The current campaign model has no separate landing-page field.
    // Open an HTTPS creative URL when supplied; otherwise record the click only.
    const url = ad.cta_url;
    if (url && /^https:\/\//i.test(url)) {
      try {
        await Linking.openURL(url);
      } catch (error) {
        console.warn('[Advertising] Could not open campaign creative.', error);
      }
    }
  };

  if (loading || !ad) return null;

  const imageUrl =
    ad.creative_type === 'image' &&
    ad.creative_url &&
    /^https:\/\//i.test(ad.creative_url)
      ? ad.creative_url
      : null;

  return (
    <View style={[styles.container, style]}>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={`Advertisement: ${ad.headline}`}
        style={[
          styles.adContainer,
          size === 'largeBanner' && styles.largeBanner,
          size === 'mediumRectangle' && styles.mediumRectangle,
          fullWidth && styles.fullWidthAdContainer,
          terracotta && styles.terracottaAdContainer,
          charcoal && styles.charcoalAdContainer,
        ]}
        onPress={handleAdPress}
        activeOpacity={0.9}
      >
        <View style={styles.adLabelContainer}>
          <Text style={[styles.adLabel, terracotta && styles.terracottaAdLabel, charcoal && styles.charcoalAdLabel]}>{ad.is_sample ? 'SPONSORED · SAMPLE' : 'SPONSORED'}</Text>
        </View>

        {imageUrl ? (
          <Image
            source={{ uri: imageUrl }}
            style={styles.creativeImage}
            resizeMode="cover"
            accessibilityLabel={ad.headline}
          />
        ) : null}

        <View style={styles.adContent}>
          <Text style={[styles.adTitle, terracotta && styles.terracottaText, charcoal && styles.charcoalText]} numberOfLines={2}>
            {ad.headline}
          </Text>
          <Text style={[styles.adBody, terracotta && styles.terracottaText, charcoal && styles.charcoalText]} numberOfLines={3}>
            {ad.body}
          </Text>
          {ad.advertiser_name ? (
            <Text style={[styles.advertiser, terracotta && styles.terracottaText, charcoal && styles.charcoalText]}>{ad.advertiser_name}</Text>
          ) : null}
        </View>

        <View style={[styles.ctaContainer, terracotta && styles.terracottaCta, charcoal && styles.charcoalCta]}>
          <Text style={[styles.ctaText, terracotta && styles.terracottaCtaText, charcoal && styles.charcoalCtaText]}>{ad.cta_label || 'Learn More'}</Text>
        </View>
      </TouchableOpacity>
    </View>
  );
};

// Real native AdMob rewarded-ad hook.
// Client callbacks are for UI feedback only; never fulfil airtime/data here.
export const useRewardedAd = (
  token: string | null,
  userId: string | null,
  rewardKind: 'airtime' | 'data',
  onReward?: (amount: number, type: string) => void,
) => {
  const [isLoaded, setIsLoaded] = useState(false);
  const [adInstance, setAdInstance] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const callbackRef = useRef(onReward);
  callbackRef.current = onReward;
  const generation = useRef(0);

  const loadRewardedAd = useCallback(async () => {
    const ticket = ++generation.current;
    setIsLoaded(false);
    setAdInstance(null);
    setError(null);

    if (!token || !userId) {
      setError('Sign in to access airtime and data rewards.');
      return;
    }

    try {
      if (__DEV__) {
        throw new Error('Rewarded airtime/data is disabled in development builds.');
      }
      const { createRewardIntent } = require('../services/rewardService');
      const intent = await createRewardIntent(token, rewardKind);
      if (ticket !== generation.current) return;

      const ads = require('react-native-google-mobile-ads');
      const unitId = intent.adUnitId;

      const rewarded = ads.RewardedAd.createForAdRequest(unitId, {
        serverSideVerificationOptions: {
          userId,
          customData: intent.customData,
        },
      });

      const subscriptions = [
        rewarded.addAdEventListener(ads.RewardedAdEventType.LOADED, () => {
          if (ticket === generation.current) {
            setAdInstance({ ad: rewarded, subscriptions, ticket });
            setIsLoaded(true);
          } else {
            subscriptions.forEach((s: { remove: () => void }) => s.remove());
          }
        }),
        rewarded.addAdEventListener(ads.RewardedAdEventType.EARNED_REWARD,
          (reward: { amount: number; type: string }) => {
            // UI feedback only. Never fulfil a reward from this client callback.
            if (ticket === generation.current) callbackRef.current?.(reward.amount, reward.type);
          }),
        rewarded.addAdEventListener(ads.AdEventType.CLOSED, () => {
          subscriptions.forEach((s: { remove: () => void }) => s.remove());
          if (ticket === generation.current) {
            setIsLoaded(false);
            setAdInstance(null);
          }
        }),
        rewarded.addAdEventListener(ads.AdEventType.ERROR, () => {
          subscriptions.forEach((s: { remove: () => void }) => s.remove());
          if (ticket === generation.current) {
            setIsLoaded(false);
            setAdInstance(null);
            setError('The ad could not be loaded. Please try again.');
          }
        }),
      ];
      rewarded.load();
    } catch (e: any) {
      if (ticket === generation.current) {
        setError(e?.response?.data?.detail || e?.message || 'Unable to prepare a rewarded ad.');
      }
    }
  }, [token, userId, rewardKind]);

  useEffect(() => {
    void loadRewardedAd();
    return () => { ++generation.current; };
  }, [loadRewardedAd]);

  const showRewardedAd = useCallback(async (): Promise<boolean> => {
    if (!adInstance || !isLoaded) return false;
    try {
      setIsLoaded(false);
      await adInstance.ad.show();
      return true;
    } catch (e: any) {
      setError(e?.message || 'Unable to show the ad.');
      return false;
    }
  }, [adInstance, isLoaded]);

  return { isLoaded, error, showRewardedAd, loadRewardedAd };
};

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    width: '100%',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  adContainer: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: Colors.white,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
  largeBanner: {
    maxWidth: 400,
  },
  mediumRectangle: {
    minHeight: 180,
    flexDirection: 'column',
    alignItems: 'stretch',
  },
  adLabelContainer: {
    position: 'absolute',
    top: 5,
    left: 8,
    zIndex: 1,
  },
  adLabel: {
    fontSize: 9,
    fontWeight: '700',
    color: Colors.textMuted,
    backgroundColor: Colors.iceBlue,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 2,
  },
  creativeImage: {
    width: 76,
    height: 76,
    borderRadius: 6,
    marginRight: 10,
    marginTop: 10,
  },
  adContent: {
    flex: 1,
    paddingTop: 12,
  },
  adTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.textPrimary,
    marginBottom: 3,
  },
  adBody: {
    fontSize: 12,
    color: Colors.textSecondary,
    lineHeight: 16,
  },
  advertiser: {
    fontSize: 10,
    color: Colors.textMuted,
    marginTop: 4,
  },
  ctaContainer: {
    backgroundColor: Colors.corporateBlue,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 4,
    marginLeft: 8,
    marginTop: 12,
  },
  ctaText: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.white,
  },
  fullWidthAdContainer: { maxWidth: '100%' },
  terracottaAdContainer: { backgroundColor: '#D96540', borderColor: '#D96540' },
  terracottaAdLabel: { backgroundColor: '#FFF0E8', color: '#8C351F' },
  terracottaText: { color: '#FFFFFF' },
  terracottaCta: { backgroundColor: '#FFFFFF' },
  terracottaCtaText: { color: '#8C351F' },
  charcoalAdContainer: { backgroundColor: '#343A40', borderColor: '#343A40' },
  charcoalAdLabel: { backgroundColor: '#FFFFFF', color: '#343A40' },
  charcoalText: { color: '#FFFFFF' },
  charcoalCta: { backgroundColor: '#FFFFFF' },
  charcoalCtaText: { color: '#343A40' },
});

export default AdBanner;
