import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput,
  View, useWindowDimensions,
} from 'react-native';
import axios from 'axios';

const API_BASE = (process.env.EXPO_PUBLIC_BACKEND_URL || '').replace(/\/$/, '');
const COLOURS = {
  mustard: '#E4C447',
  terracotta: '#B96F55',
  charcoal: '#26352D',
  ink: '#252A27',
  muted: '#737B75',
  line: '#E7E9E6',
  surface: '#FFFFFF',
  canvas: '#F6F7F5',
  pale: '#F5F0E9',
};

type Advertiser = {
  id: string;
  organization_name: string;
  advertiser_type: 'bank' | 'insurer' | 'other_fsi';
  legal_name: string;
  registration_number: string;
  contact_name: string;
  email: string;
  phone: string;
  website?: string | null;
  country: string;
  status: 'pending' | 'approved' | 'rejected' | 'suspended';
  created_at: string;
  reviewed_at?: string | null;
  review_reason?: string | null;
};

type Filter = 'all' | Advertiser['status'];

function dateLabel(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
}

function statusColour(status: string) {
  if (status === 'approved') return { bg: '#EEF3EF', fg: '#355A43' };
  if (status === 'pending') return { bg: '#FBF5DE', fg: '#79651C' };
  if (status === 'rejected') return { bg: '#F8ECE8', fg: '#96513D' };
  return { bg: '#ECEFED', fg: '#555E58' };
}

function ActionButton({ label, onPress, tone = 'dark', disabled = false }: {
  label: string; onPress: () => void; tone?: 'dark' | 'mustard' | 'outline'; disabled?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.action, tone === 'mustard' ? styles.actionMustard : tone === 'outline' ? styles.actionOutline : styles.actionDark, disabled && styles.disabled, pressed && !disabled && styles.pressed]}>
      <Text style={[styles.actionText, tone === 'mustard' && styles.actionTextDark, tone === 'outline' && styles.actionTextDark]}>{label}</Text>
    </Pressable>
  );
}

export default function PlatformAdminPortal() {
  const { width } = useWindowDimensions();
  const compact = width < 760;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [adminName, setAdminName] = useState('');
  const [items, setItems] = useState<Advertiser[]>([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<Advertiser | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const api = useMemo(() => axios.create({ baseURL: API_BASE, timeout: 20000 }), []);

  const loadAdvertisers = useCallback(async (authToken: string, nextFilter: Filter) => {
    if (!API_BASE) throw new Error('The backend URL is not configured for this web build.');
    const response = await api.get('/api/advertising/platform-admin/advertisers', {
      headers: { Authorization: 'Bearer ' + authToken },
      params: { limit: 100, offset: 0, ...(nextFilter === 'all' ? {} : { status_filter: nextFilter }) },
    });
    setItems(response.data.items || []);
    setTotal(response.data.total || 0);
  }, [api]);

  const signIn = async () => {
    setError(''); setNotice(''); setLoading(true);
    try {
      if (!API_BASE) throw new Error('The backend URL is not configured for this web build.');
      const response = await api.post('/api/advertising/platform-admin/login', { email: email.trim(), password });
      const accessToken = response.data.access_token as string;
      setToken(accessToken);
      setAdminName(response.data.administrator?.name || 'Platform administrator');
      await loadAdvertisers(accessToken, filter);
      setPassword('');
    } catch (e: any) {
      setToken('');
      setError(e.response?.data?.detail || e.message || 'Unable to sign in. Please try again.');
    } finally { setLoading(false); }
  };

  const refresh = useCallback(async () => {
    if (!token) return;
    setLoading(true); setError('');
    try { await loadAdvertisers(token, filter); }
    catch (e: any) { setError(e.response?.data?.detail || 'Could not load advertiser records.'); }
    finally { setLoading(false); }
  }, [token, filter, loadAdvertisers]);

  useEffect(() => { if (token) void refresh(); }, [filter, token]); // refresh when the status filter changes

  const changeStatus = async (advertiser: Advertiser, status: 'approved' | 'rejected' | 'suspended') => {
    const reason = status === 'approved' ? 'Approved through the Clubvel Advertising Management Portal.' :
      status === 'rejected' ? 'Application rejected through the Clubvel Advertising Management Portal.' :
      'Account suspended through the Clubvel Advertising Management Portal.';
    setBusyId(advertiser.id); setError(''); setNotice('');
    try {
      await api.patch('/api/advertising/platform-admin/advertisers/' + advertiser.id + '/status',
        { status, reason }, { headers: { Authorization: 'Bearer ' + token } });
      setSelected(null);
      setNotice(advertiser.organization_name + ' was ' + status + '.');
      await loadAdvertisers(token, filter);
    } catch (e: any) {
      setError(e.response?.data?.detail || 'The status could not be changed.');
    } finally { setBusyId(''); }
  };

  const signOut = async () => {
    try { await api.post('/api/advertising/platform-admin/logout', {}, { headers: { Authorization: 'Bearer ' + token } }); } catch {}
    setToken(''); setItems([]); setTotal(0); setSelected(null); setAdminName('');
  };

  const counts = {
    pending: filter === 'pending' ? total : items.filter(x => x.status === 'pending').length,
    approved: filter === 'approved' ? total : items.filter(x => x.status === 'approved').length,
    rejected: filter === 'rejected' ? total : items.filter(x => x.status === 'rejected').length,
    suspended: filter === 'suspended' ? total : items.filter(x => x.status === 'suspended').length,
  };

  if (!token) {
    return (
      <View style={styles.loginPage}>
        <View style={styles.loginBrand}>
          <View style={styles.logoMark}><Text style={styles.logoLetter}>c</Text></View>
          <Text style={styles.brandName}>clubvel</Text>
          <Text style={styles.brandSub}>ADVERTISING PLATFORM</Text>
        </View>
        <View style={styles.loginCard}>
          <Text style={styles.eyebrow}>PLATFORM ADMINISTRATION</Text>
          <Text style={styles.loginTitle}>Welcome back</Text>
          <Text style={styles.bodyMuted}>Sign in to manage Clubvel's financial services advertising partners.</Text>
          <Text style={styles.fieldLabel}>Administrator email</Text>
          <TextInput value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email" placeholder="you@clubvel.co.za" style={styles.input} />
          <Text style={styles.fieldLabel}>Password</Text>
          <TextInput value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" placeholder="Enter your password" style={styles.input} onSubmitEditing={signIn} />
          {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
          <ActionButton label={loading ? 'Signing in…' : 'Sign in'} onPress={signIn} tone="mustard" disabled={loading || !email.trim() || !password} />
          {loading ? <ActivityIndicator color={COLOURS.charcoal} style={{ marginTop: 14 }} /> : null}
          <Text style={styles.loginFoot}>Secure access for authorised Clubvel administrators only.</Text>
        </View>
        <Text style={styles.footer}>CLUBVEL · FINANCIAL SERVICES ADVERTISING</Text>
      </View>
    );
  }

  const visibleItems = items;
  const filters: { label: string; value: Filter }[] = [
    { label: 'All advertisers', value: 'all' }, { label: 'Pending', value: 'pending' },
    { label: 'Approved', value: 'approved' }, { label: 'Rejected', value: 'rejected' }, { label: 'Suspended', value: 'suspended' },
  ];

  return (
    <View style={styles.app}>
      <View style={[styles.sidebar, compact && styles.sidebarCompact]}>
        <View style={styles.sideBrand}><View style={styles.sideLogo}><Text style={styles.sideLogoText}>c</Text></View>{!compact && <View><Text style={styles.sideBrandName}>clubvel</Text><Text style={styles.sideBrandSub}>ADVERTISING</Text></View>}</View>
        <Text style={styles.sideSection}>WORKSPACE</Text>
        <View style={styles.sideItemActive}><Text style={styles.sideIcon}>▦</Text>{!compact && <Text style={styles.sideItemText}>Overview</Text>}</View>
        <View style={styles.sideItem}><Text style={styles.sideIcon}>▤</Text>{!compact && <Text style={styles.sideItemText}>Advertisers</Text>}</View>
        <View style={styles.sideItem}><Text style={styles.sideIcon}>▣</Text>{!compact && <Text style={styles.sideItemText}>Campaigns</Text>}</View>
        <View style={styles.sideItem}><Text style={styles.sideIcon}>▥</Text>{!compact && <Text style={styles.sideItemText}>Placements</Text>}</View>
        <View style={styles.sideDivider} />
        <Text style={styles.sideSection}>MANAGEMENT</Text>
        <View style={styles.sideItem}><Text style={styles.sideIcon}>◷</Text>{!compact && <Text style={styles.sideItemText}>Reports</Text>}</View>
        <View style={styles.sideItem}><Text style={styles.sideIcon}>⚙</Text>{!compact && <Text style={styles.sideItemText}>Settings</Text>}</View>
        <View style={styles.sideBottom}><Text style={styles.adminInitial}>{adminName.slice(0,1).toUpperCase()}</Text>{!compact && <View style={{ flex: 1 }}><Text style={styles.adminName}>{adminName}</Text><Text style={styles.adminRole}>Platform administrator</Text></View>}<Pressable onPress={signOut}><Text style={styles.signOut}>↪</Text></Pressable></View>
      </View>
      <ScrollView style={styles.mainScroll} contentContainerStyle={styles.mainContent}>
        <View style={styles.topbar}><View><Text style={styles.breadcrumb}>Clubvel / Platform</Text><Text style={styles.pageTitle}>Overview</Text></View><View style={styles.topRight}><View style={styles.environment}><View style={styles.environmentDot} /><Text style={styles.environmentText}>STAGING</Text></View><Text style={styles.topDate}>{new Date().toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })}</Text></View></View>
        <View style={styles.welcomeRow}><View style={{ flex: 1 }}><Text style={styles.welcomeTitle}>Good to see you, {adminName.split(' ')[0]}</Text><Text style={styles.bodyMuted}>Here's what's happening across your advertising platform.</Text></View><ActionButton label={loading ? 'Refreshing…' : '↻  Refresh'} onPress={refresh} tone="outline" disabled={loading} /></View>
        {error ? <Text accessibilityRole="alert" style={styles.errorBanner}>{error}</Text> : null}
        {notice ? <Text style={styles.noticeBanner}>{notice}</Text> : null}
        <View style={[styles.statsGrid, compact && styles.statsGridCompact]}>
          {[
            { label: 'Total advertisers', value: total, note: 'In current view' },
            { label: 'Pending review', value: counts.pending, note: 'Awaiting a decision', highlight: true },
            { label: 'Approved', value: counts.approved, note: 'Eligible for campaigns' },
            { label: 'Suspended / rejected', value: counts.suspended + counts.rejected, note: 'Not currently active' },
          ].map((stat, index) => <View key={stat.label} style={[styles.statCard, stat.highlight && styles.statHighlight, compact && styles.statCardCompact]}><Text style={styles.statLabel}>{stat.label}</Text><Text style={styles.statValue}>{stat.value}</Text><Text style={styles.statNote}>{stat.note}</Text><View style={[styles.statAccent, index === 1 && styles.statAccentMustard]} /></View>)}
        </View>
        <View style={styles.sectionHeader}><View><Text style={styles.sectionTitle}>Advertiser applications</Text><Text style={styles.bodyMuted}>Review and manage financial services partners.</Text></View><Text style={styles.resultCount}>{total} records</Text></View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {filters.map(f => <Pressable key={f.value} onPress={() => setFilter(f.value)} style={[styles.filterChip, filter === f.value && styles.filterChipActive]}><Text style={[styles.filterText, filter === f.value && styles.filterTextActive]}>{f.label}</Text></Pressable>)}
        </ScrollView>
        <View style={styles.tableCard}>
          <View style={styles.tableHead}><Text style={[styles.tableHeadText, { flex: 2.2 }]}>ORGANISATION</Text><Text style={[styles.tableHeadText, { flex: 1 }]}>TYPE</Text><Text style={[styles.tableHeadText, { flex: 1 }]}>SUBMITTED</Text><Text style={[styles.tableHeadText, { flex: 1 }]}>STATUS</Text><Text style={[styles.tableHeadText, { width: 82, textAlign: 'right' }]}>ACTION</Text></View>
          {loading && !visibleItems.length ? <ActivityIndicator color={COLOURS.charcoal} style={{ padding: 28 }} /> : visibleItems.length ? visibleItems.map(ad => {
            const sc = statusColour(ad.status);
            return <View key={ad.id} style={styles.tableRow}><View style={{ flex: 2.2, minWidth: 140 }}><Text style={styles.orgName}>{ad.organization_name}</Text><Text style={styles.orgSub}>{ad.country} · {ad.legal_name}</Text></View><Text style={styles.tableCell}>{ad.advertiser_type === 'bank' ? 'Bank' : ad.advertiser_type === 'insurer' ? 'Insurer' : 'Other FSI'}</Text><Text style={styles.tableCell}>{dateLabel(ad.created_at)}</Text><View style={{ flex: 1 }}><View style={[styles.statusPill, { backgroundColor: sc.bg }]}><Text style={[styles.statusText, { color: sc.fg }]}>{ad.status}</Text></View></View><Pressable style={styles.viewAction} onPress={() => setSelected(ad)}><Text style={styles.viewActionText}>View →</Text></Pressable></View>;
          }) : <View style={styles.emptyState}><Text style={styles.emptyTitle}>No advertisers in this view</Text><Text style={styles.bodyMuted}>New applications will appear here when submitted.</Text></View>}
        </View>
        <Text style={styles.footerNote}>Clubvel Advertising Platform · Staging environment · Member services remain separate.</Text>
      </ScrollView>
      {selected ? <View style={styles.modalBackdrop}><View style={[styles.detailCard, compact && styles.detailCardCompact]}><View style={styles.detailHeader}><View style={{ flex: 1 }}><Text style={styles.eyebrow}>ADVERTISER PROFILE</Text><Text style={styles.detailTitle}>{selected.organization_name}</Text><Text style={styles.bodyMuted}>{selected.legal_name}</Text></View><Pressable onPress={() => setSelected(null)}><Text style={styles.closeButton}>✕</Text></Pressable></View><View style={styles.detailGrid}>{[['Advertiser type', selected.advertiser_type],['Registration number', selected.registration_number],['Contact person', selected.contact_name],['Email', selected.email],['Phone', selected.phone],['Country', selected.country],['Website', selected.website || '—'],['Submitted', dateLabel(selected.created_at)],['Reviewed', dateLabel(selected.reviewed_at)],['Review note', selected.review_reason || '—']].map(([label, value]) => <View key={label} style={styles.detailField}><Text style={styles.detailLabel}>{label}</Text><Text selectable style={styles.detailValue}>{value}</Text></View>)}</View><View style={styles.detailActions}><ActionButton label="Close" onPress={() => setSelected(null)} tone="outline" />{selected.status === 'pending' ? <><ActionButton label="Reject" onPress={() => changeStatus(selected, 'rejected')} tone="outline" disabled={busyId === selected.id} /><ActionButton label={busyId === selected.id ? 'Approving…' : 'Approve advertiser'} onPress={() => changeStatus(selected, 'approved')} tone="mustard" disabled={busyId === selected.id} /></> : selected.status === 'approved' ? <ActionButton label="Suspend account" onPress={() => changeStatus(selected, 'suspended')} tone="outline" disabled={busyId === selected.id} /> : null}</View></View></View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  loginPage: { flex: 1, minHeight: '100vh' as any, backgroundColor: COLOURS.canvas, alignItems: 'center', justifyContent: 'center', padding: 24 },
  loginBrand: { alignItems: 'center', marginBottom: 28 },
  logoMark: { width: 48, height: 48, borderRadius: 15, backgroundColor: COLOURS.terracotta, alignItems: 'center', justifyContent: 'center' },
  logoLetter: { color: '#fff', fontSize: 34, fontWeight: '800', lineHeight: 40 },
  brandName: { color: COLOURS.charcoal, fontSize: 27, fontWeight: '800', letterSpacing: -1, marginTop: 10 },
  brandSub: { color: COLOURS.muted, fontSize: 9, letterSpacing: 2.2, fontWeight: '700', marginTop: 3 },
  loginCard: { width: '100%', maxWidth: 430, backgroundColor: '#fff', borderRadius: 18, padding: 32, borderWidth: 1, borderColor: COLOURS.line, shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 22, shadowOffset: { width: 0, height: 8 } },
  eyebrow: { color: COLOURS.terracotta, fontSize: 10, fontWeight: '800', letterSpacing: 1.5 },
  loginTitle: { color: COLOURS.ink, fontSize: 29, fontWeight: '800', marginTop: 10, letterSpacing: -0.8 },
  bodyMuted: { color: COLOURS.muted, fontSize: 13, lineHeight: 20, marginTop: 5 },
  fieldLabel: { color: COLOURS.ink, fontSize: 12, fontWeight: '700', marginTop: 22, marginBottom: 8 },
  input: { height: 48, borderWidth: 1, borderColor: COLOURS.line, borderRadius: 9, paddingHorizontal: 13, color: COLOURS.ink, backgroundColor: '#fff', fontSize: 14, outlineStyle: 'none' as any },
  error: { color: '#A13D2C', fontSize: 12, marginTop: 12 },
  action: { minHeight: 42, paddingHorizontal: 16, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  actionMustard: { backgroundColor: COLOURS.mustard },
  actionDark: { backgroundColor: COLOURS.charcoal },
  actionOutline: { borderWidth: 1, borderColor: '#D8DDD8', backgroundColor: '#fff' },
  actionText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  actionTextDark: { color: COLOURS.charcoal },
  disabled: { opacity: 0.55 },
  pressed: { opacity: 0.78 },
  loginFoot: { color: COLOURS.muted, fontSize: 11, textAlign: 'center', marginTop: 22, lineHeight: 17 },
  footer: { color: '#929992', fontSize: 9, letterSpacing: 1.5, marginTop: 28 },
  app: { flex: 1, minHeight: '100vh' as any, flexDirection: 'row', backgroundColor: COLOURS.canvas },
  sidebar: { width: 238, backgroundColor: '#fff', borderRightWidth: 1, borderRightColor: COLOURS.line, paddingHorizontal: 18, paddingTop: 25, paddingBottom: 18 },
  sidebarCompact: { width: 66, paddingHorizontal: 9 },
  sideBrand: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 7, marginBottom: 42 },
  sideLogo: { width: 34, height: 34, borderRadius: 11, backgroundColor: COLOURS.terracotta, alignItems: 'center', justifyContent: 'center' },
  sideLogoText: { color: '#fff', fontSize: 25, fontWeight: '800' },
  sideBrandName: { color: COLOURS.charcoal, fontSize: 19, fontWeight: '800', letterSpacing: -0.7 },
  sideBrandSub: { color: COLOURS.muted, fontSize: 8, letterSpacing: 1.5, marginTop: 1 },
  sideSection: { color: '#9AA19B', fontSize: 9, letterSpacing: 1.4, fontWeight: '800', marginHorizontal: 9, marginBottom: 12, marginTop: 10 },
  sideItemActive: { height: 43, borderRadius: 9, backgroundColor: '#F8F3E2', flexDirection: 'row', alignItems: 'center', gap: 13, paddingHorizontal: 12, marginBottom: 5 },
  sideItem: { height: 43, borderRadius: 9, flexDirection: 'row', alignItems: 'center', gap: 13, paddingHorizontal: 12, marginBottom: 5 },
  sideIcon: { color: COLOURS.charcoal, fontSize: 17, width: 18, textAlign: 'center' },
  sideItemText: { color: '#505952', fontSize: 12, fontWeight: '600' },
  sideDivider: { height: 1, backgroundColor: COLOURS.line, marginVertical: 18 },
  sideBottom: { marginTop: 'auto', borderTopWidth: 1, borderTopColor: COLOURS.line, paddingTop: 17, flexDirection: 'row', alignItems: 'center', gap: 9 },
  adminInitial: { width: 32, height: 32, borderRadius: 16, backgroundColor: COLOURS.mustard, color: COLOURS.charcoal, textAlign: 'center', textAlignVertical: 'center', overflow: 'hidden', fontWeight: '800', paddingTop: 7 },
  adminName: { color: COLOURS.ink, fontSize: 11, fontWeight: '700' },
  adminRole: { color: COLOURS.muted, fontSize: 9, marginTop: 3 },
  signOut: { color: COLOURS.muted, fontSize: 20, paddingHorizontal: 4 },
  mainScroll: { flex: 1 },
  mainContent: { paddingHorizontal: 34, paddingTop: 27, paddingBottom: 40, maxWidth: 1440, width: '100%', alignSelf: 'center' },
  topbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 20, borderBottomWidth: 1, borderBottomColor: COLOURS.line },
  breadcrumb: { color: COLOURS.muted, fontSize: 11 },
  pageTitle: { color: COLOURS.ink, fontSize: 25, fontWeight: '800', marginTop: 5, letterSpacing: -0.7 },
  topRight: { alignItems: 'flex-end', gap: 7 },
  environment: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#F8F3E2', paddingHorizontal: 9, paddingVertical: 5, borderRadius: 20 },
  environmentDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#A98A1C' },
  environmentText: { color: '#79651C', fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  topDate: { color: COLOURS.muted, fontSize: 10 },
  welcomeRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 25, marginBottom: 23 },
  welcomeTitle: { color: COLOURS.ink, fontSize: 20, fontWeight: '800', letterSpacing: -0.5 },
  statsGrid: { flexDirection: 'row', gap: 13, marginBottom: 34 },
  statsGridCompact: { flexWrap: 'wrap' },
  statCard: { flex: 1, minWidth: 145, backgroundColor: '#fff', borderWidth: 1, borderColor: COLOURS.line, borderRadius: 12, padding: 17, overflow: 'hidden' },
  statCardCompact: { flexBasis: '45%' },
  statHighlight: { backgroundColor: '#FFFCF2', borderColor: '#E9DFAF' },
  statLabel: { color: COLOURS.muted, fontSize: 11, fontWeight: '600' },
  statValue: { color: COLOURS.ink, fontSize: 29, fontWeight: '800', marginTop: 10 },
  statNote: { color: COLOURS.muted, fontSize: 10, marginTop: 4 },
  statAccent: { height: 3, width: 30, backgroundColor: COLOURS.terracotta, borderRadius: 2, marginTop: 13 },
  statAccentMustard: { backgroundColor: COLOURS.mustard },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 15 },
  sectionTitle: { color: COLOURS.ink, fontSize: 17, fontWeight: '800' },
  resultCount: { color: COLOURS.muted, fontSize: 11 },
  filterRow: { flexDirection: 'row', gap: 8, paddingBottom: 15 },
  filterChip: { borderWidth: 1, borderColor: COLOURS.line, borderRadius: 20, paddingHorizontal: 13, paddingVertical: 8, backgroundColor: '#fff' },
  filterChipActive: { borderColor: COLOURS.charcoal, backgroundColor: COLOURS.charcoal },
  filterText: { color: '#5F6861', fontSize: 11, fontWeight: '600' },
  filterTextActive: { color: '#fff' },
  tableCard: { backgroundColor: '#fff', borderWidth: 1, borderColor: COLOURS.line, borderRadius: 12, overflow: 'hidden' },
  tableHead: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#FAFBF9', borderBottomWidth: 1, borderBottomColor: COLOURS.line, paddingHorizontal: 17, paddingVertical: 13, gap: 10 },
  tableHeadText: { color: '#929A93', fontSize: 9, fontWeight: '800', letterSpacing: 0.8 },
  tableRow: { minHeight: 69, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 17, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#F0F1EF', gap: 10 },
  orgName: { color: COLOURS.ink, fontSize: 12, fontWeight: '800' },
  orgSub: { color: COLOURS.muted, fontSize: 10, marginTop: 4 },
  tableCell: { flex: 1, color: '#566058', fontSize: 10 },
  statusPill: { alignSelf: 'flex-start', borderRadius: 20, paddingHorizontal: 9, paddingVertical: 5 },
  statusText: { fontSize: 9, fontWeight: '800', textTransform: 'capitalize' },
  viewAction: { width: 82, alignItems: 'flex-end' },
  viewActionText: { color: COLOURS.charcoal, fontSize: 11, fontWeight: '800' },
  emptyState: { padding: 38, alignItems: 'center' },
  emptyTitle: { color: COLOURS.ink, fontSize: 14, fontWeight: '800' },
  footerNote: { color: '#929992', fontSize: 10, marginTop: 24, textAlign: 'center' },
  errorBanner: { color: '#963E2C', backgroundColor: '#F8ECE8', padding: 12, borderRadius: 8, marginBottom: 14, fontSize: 12 },
  noticeBanner: { color: '#355A43', backgroundColor: '#EEF3EF', padding: 12, borderRadius: 8, marginBottom: 14, fontSize: 12 },
  modalBackdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(25,32,27,0.42)', alignItems: 'center', justifyContent: 'center', padding: 20 },
  detailCard: { width: '100%', maxWidth: 690, backgroundColor: '#fff', borderRadius: 16, padding: 25, maxHeight: '90%' },
  detailCardCompact: { padding: 18 },
  detailHeader: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 20 },
  detailTitle: { color: COLOURS.ink, fontSize: 23, fontWeight: '800', marginTop: 7 },
  closeButton: { color: COLOURS.muted, fontSize: 20, padding: 4 },
  detailGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 0 },
  detailField: { width: '50%', paddingVertical: 11, paddingRight: 12, borderTopWidth: 1, borderTopColor: '#F0F1EF' },
  detailLabel: { color: COLOURS.muted, fontSize: 10, marginBottom: 5, textTransform: 'capitalize' },
  detailValue: { color: COLOURS.ink, fontSize: 12, fontWeight: '600' },
  detailActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 9, marginTop: 20 },
});
