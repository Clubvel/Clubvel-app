import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, FlatList, Linking, LayoutChangeEvent,
  NativeSyntheticEvent, NativeScrollEvent, ListRenderItemInfo,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import axios from 'axios';
import { useAuth } from '../contexts/AuthContext';
import { recordAdEvent } from '../services/adTracking';
import AdLogoTile, { readableOn } from './AdLogoTile';

const API_URL = process.env.EXPO_PUBLIC_BACKEND_URL;
const isHttps = (v?: string | null): v is string => !!v && /^https:\/\//i.test(v);
const LINES = [60, 50, 42, 36, 32, 0, 80, 80, 80, 80];

type Item = {
  id: string; headline: string; body: string; advertiser_name?: string; placement: string;
  cta_label?: string | null; cta_url?: string | null; is_sample?: boolean;
  brand_color?: string | null; accent_color?: string | null;
};

export default function ClubvelSpotlight({
  placement = 'member_home',
}: { placement?: string; scrollY?: number; viewportHeight?: number }) {
  const { token } = useAuth();
  const [items, setItems] = useState<Item[]>([]);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState(0);
  const seen = useRef<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!token || !API_URL) { setItems([]); return; }
      try {
        const r = await axios.get(`${API_URL}/api/advertising/spotlight`, {
          params: { placement, limit: 5 }, headers: { Authorization: `Bearer ${token}` }, timeout: 12000,
        });
        if (alive) { seen.current = new Set(); setActive(0); setItems(((r.data?.items ?? []) as Item[]).filter(i => i.placement === placement)); }
      } catch (e: any) {
        if (alive) setItems([]);
        console.warn('[Spotlight] Could not load:', e.response?.data?.detail || e.message);
      }
    })();
    return () => { alive = false; };
  }, [placement, token]);

  useEffect(() => {
    const item = items[active];
    if (!item || seen.current.has(item.id)) return;
    seen.current.add(item.id);
    void recordAdEvent(token, item.id, placement, 'impression');
  }, [items, active, token, placement]);

  const open = async (item: Item) => {
    void recordAdEvent(token, item.id, placement, 'click');
    if (isHttps(item.cta_url)) { try { await Linking.openURL(item.cta_url); } catch {} }
  };

  if (items.length === 0) return null;

  const renderItem = ({ item }: ListRenderItemInfo<Item>) => {
    const bg = item.brand_color || '#1F2A30';
    const ac = item.accent_color || '#DC714D';
    const fg = readableOn(bg);
    const name = item.advertiser_name || 'Sponsored';
    return (
      <View style={{ width, paddingHorizontal: 16 }}>
        <TouchableOpacity activeOpacity={0.93} onPress={() => void open(item)} accessibilityRole="button"
          accessibilityLabel={`${name}: ${item.headline}. ${item.cta_label || 'Learn more'}`}
          style={{ backgroundColor: bg, borderRadius: 22, padding: 16, overflow: 'hidden' }}>
          <View pointerEvents="none" style={{ position: 'absolute', right: 8, bottom: 0, flexDirection: 'row', alignItems: 'flex-end', height: 150, gap: 11 }}>
            {LINES.map((h, i) => (h ? <View key={i} style={{ width: 1, height: h + 60, backgroundColor: fg, opacity: 0.12 }} /> : <View key={i} style={{ width: 14 }} />))}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <AdLogoTile name={item.advertiser_name} accent={ac} height={40} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 14, fontWeight: '700', color: fg }}>{name}</Text>
              <Text style={{ fontSize: 11, color: fg, opacity: 0.7 }}>Ad{item.is_sample ? ' · Sample' : ''}</Text>
            </View>
          </View>
          <Text style={{ fontSize: 25, lineHeight: 30, fontWeight: '800', color: fg, marginTop: 26, maxWidth: '80%' }}>{item.headline}</Text>
          <Text style={{ fontSize: 13, lineHeight: 19, color: fg, opacity: 0.85, marginTop: 8, maxWidth: '80%' }}>{item.body}</Text>
          {isHttps(item.cta_url) ? (
            <View style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 16, backgroundColor: ac, borderRadius: 999, paddingVertical: 10, paddingHorizontal: 16 }}>
              <Text style={{ fontSize: 14, fontWeight: '700', color: readableOn(ac) }}>{item.cta_label || 'Learn more'}</Text>
              <Ionicons name="arrow-forward" size={17} color={readableOn(ac)} />
            </View>
          ) : null}
        </TouchableOpacity>
        {item.is_sample ? (
          <Text style={{ fontSize: 10, color: '#8A929C', textAlign: 'center', marginTop: 6 }}>
            Sample · illustrative mock-up, not affiliated with the brand.
          </Text>
        ) : null}
      </View>
    );
  };

  return (
    <View onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)} style={{ width: '100%', paddingTop: 14, paddingBottom: 12 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 20, marginBottom: 8 }}>
        <Text style={{ fontSize: 11, letterSpacing: 0.8, color: '#5E634F' }}>Clubvel Spotlight</Text>
        {items.length > 1 ? <Text style={{ fontSize: 12, color: '#5E634F' }}>{active + 1}/{items.length}</Text> : null}
      </View>
      {width > 0 ? (
        <FlatList data={items} horizontal pagingEnabled showsHorizontalScrollIndicator={false}
          keyExtractor={i => i.id} renderItem={renderItem}
          getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
          onMomentumScrollEnd={(e: NativeSyntheticEvent<NativeScrollEvent>) =>
            setActive(Math.max(0, Math.min(items.length - 1, Math.round(e.nativeEvent.contentOffset.x / width))))} />
      ) : null}
    </View>
  );
}
