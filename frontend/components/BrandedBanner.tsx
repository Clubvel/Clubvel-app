import React, { useEffect, useRef, useState } from 'react';
import { Linking, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import axios from 'axios';
import { useAuth } from '../contexts/AuthContext';
import { recordAdEvent } from '../services/adTracking';
import AdLogoTile, { readableOn } from './AdLogoTile';

const API_URL = process.env.EXPO_PUBLIC_BACKEND_URL;
const isHttps = (v?: string | null): v is string => !!v && /^https:\/\//i.test(v);

type Delivered = {
  id: string; headline: string; body: string; advertiser_name?: string; placement: string;
  cta_label?: string | null; cta_url?: string | null; is_sample?: boolean;
  brand_color?: string | null; accent_color?: string | null;
};

export default function BrandedBanner({ placement }: { placement: string }) {
  const { token } = useAuth();
  const [ad, setAd] = useState<Delivered | null>(null);
  const sent = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!token || !API_URL) { setAd(null); return; }
      try {
        const r = await axios.get(`${API_URL}/api/advertising/delivery`, {
          params: { placement }, headers: { Authorization: `Bearer ${token}` }, timeout: 12000,
        });
        const d = r.data?.ad as Delivered | null;
        if (alive) { setAd(d && d.placement === placement ? d : null); sent.current = null; }
      } catch (e: any) {
        if (alive) setAd(null);
        console.warn('[Banner] Could not load:', e.response?.data?.detail || e.message);
      }
    })();
    return () => { alive = false; };
  }, [placement, token]);

  useEffect(() => {
    if (!ad || sent.current === ad.id) return;
    sent.current = ad.id;
    void recordAdEvent(token, ad.id, placement, 'impression');
  }, [ad, token, placement]);

  if (!ad) return null;
  const bg = ad.brand_color || '#1F2A30';
  const ac = ad.accent_color || '#DC714D';
  const fg = readableOn(bg);
  const name = ad.advertiser_name || 'Sponsored';

  const open = async () => {
    void recordAdEvent(token, ad.id, placement, 'click');
    if (isHttps(ad.cta_url)) { try { await Linking.openURL(ad.cta_url); } catch {} }
  };

  return (
    <View style={{ marginHorizontal: 16, marginTop: 14, marginBottom: 4 }}>
      <TouchableOpacity activeOpacity={0.92} onPress={() => void open()} accessibilityRole="button"
        accessibilityLabel={`Advertisement from ${name}: ${ad.headline}`}
        style={{ backgroundColor: bg, borderRadius: 18, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <AdLogoTile name={ad.advertiser_name} accent={ac} height={44} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 11, color: fg, opacity: 0.75 }}>{name} · Ad{ad.is_sample ? ' · Sample' : ''}</Text>
          <Text style={{ fontSize: 15, fontWeight: '700', color: fg, marginTop: 2 }} numberOfLines={2}>{ad.headline}</Text>
        </View>
        <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: ac, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="arrow-forward" size={19} color={readableOn(ac)} />
        </View>
      </TouchableOpacity>
      {ad.is_sample ? (
        <Text style={{ fontSize: 10, color: '#8A929C', textAlign: 'center', marginTop: 5 }}>
          Sample · illustrative mock-up, not affiliated with the brand.
        </Text>
      ) : null}
    </View>
  );
}
