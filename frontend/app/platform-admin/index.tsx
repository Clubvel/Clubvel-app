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
  has_portal_access: boolean;
  created_at: string;
  reviewed_at?: string | null;
  review_reason?: string | null;
};

type Filter = 'all' | Advertiser['status'];
type Campaign = {
  id: string;
  advertiser_id: string;
  advertiser_name: string;
  name: string;
  objective: string;
  headline: string;
  body: string;
  creative_type: 'image' | 'video' | 'text';
  creative_url?: string | null;
  placements: string[];
  start_date: string;
  end_date: string;
  budget: number;
  currency: string;
  country: string;
  status: 'draft' | 'approved' | 'rejected' | 'paused' | 'completed';
};
type CampaignReport = Campaign & {
  impressions: number;
  clicks: number;
  ctr: number;
};
const PLACEMENTS = [
  ['member_home', 'Member home'],
  ['member_claims', 'Member claims'],
  ['member_payments', 'Member payments'],
  ['member_alerts', 'Member alerts'],
  ['member_community', 'Member community'],
  ['member_club', 'Member club'],
  ['treasurer_dashboard', 'Treasurer dashboard'],
  ['treasurer_contributions', 'Treasurer contributions'],
  ['treasurer_reports', 'Treasurer reports'],
  ['treasurer_members', 'Treasurer members'],
  ['treasurer_claims', 'Treasurer claims'],
] as const;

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
  const [credentialPassword, setCredentialPassword] = useState('');
  const [credentialConfirm, setCredentialConfirm] = useState('');
  const [credentialBusy, setCredentialBusy] = useState(false);
  const [showCredentialPassword, setShowCredentialPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [page, setPage] = useState<'overview' | 'advertisers' | 'campaigns' | 'reports'>('overview');
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [reportItems, setReportItems] = useState<CampaignReport[]>([]);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportAdvertiser, setReportAdvertiser] = useState('all');
  const [approvedAdvertisers, setApprovedAdvertisers] = useState<Advertiser[]>([]);
  const [campaignTotal, setCampaignTotal] = useState(0);
  const [campaignFilter, setCampaignFilter] = useState('all');
  const [campaignLoading, setCampaignLoading] = useState(false);
  const [campaignBusy, setCampaignBusy] = useState('');
  const [showCampaignForm, setShowCampaignForm] = useState(false);
  const [campaignForm, setCampaignForm] = useState({
    advertiser_id: '', name: '', objective: '', headline: '', body: '',
    creative_type: 'image' as 'image' | 'video' | 'text',
    creative_url: '', placements: ['member_home'] as string[],
    start_date: new Date().toISOString().slice(0, 10),
    end_date: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
    budget: '10000', currency: 'ZAR', country: 'ZA',
  });

  const openAdvertiser = (advertiser: Advertiser) => {
    setCredentialPassword('');
    setCredentialConfirm('');
    setShowCredentialPassword(false);
    setSelected(advertiser);
  };

  const closeAdvertiser = () => {
    setCredentialPassword('');
    setCredentialConfirm('');
    setShowCredentialPassword(false);
    setSelected(null);
  };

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
      closeAdvertiser();
      setNotice(advertiser.organization_name + ' was ' + status + '.');
      await loadAdvertisers(token, filter);
    } catch (e: any) {
      setError(e.response?.data?.detail || 'The status could not be changed.');
    } finally { setBusyId(''); }
  };

  const provisionAdvertiserAccess = async (advertiser: Advertiser) => {
    if (credentialBusy) return;

    setError('');
    setNotice('');

    if (credentialPassword.length < 12) {
      setError('The password must contain at least 12 characters.');
      return;
    }
    if (credentialPassword.length > 128) {
      setError('The password must not exceed 128 characters.');
      return;
    }
    if (credentialPassword !== credentialConfirm) {
      setError('The password entries do not match.');
      return;
    }

    setCredentialBusy(true);
    try {
      await api.put(
        '/api/advertising/platform-admin/advertisers/' + advertiser.id + '/account',
        { password: credentialPassword },
        { headers: { Authorization: 'Bearer ' + token } }
      );

      setSelected({ ...advertiser, has_portal_access: true });
      setNotice('Portal access was provisioned. Share the password with the advertiser through a secure channel.');
      await loadAdvertisers(token, filter);
    } catch (e: any) {
      setError(e.response?.data?.detail || 'Portal access could not be provisioned.');
    } finally {
      setCredentialBusy(false);
    }
  };

  const loadApprovedAdvertisers = useCallback(async () => {
    if (!token) return;
    try {
      const response = await api.get('/api/advertising/platform-admin/advertisers', {
        headers: { Authorization: 'Bearer ' + token },
        params: { status_filter: 'approved', limit: 100, offset: 0 },
      });
      setApprovedAdvertisers(response.data.items || []);
    } catch (e: any) {
      setError(e.response?.data?.detail || 'Could not load approved advertisers.');
    }
  }, [api, token]);

  const loadCampaigns = useCallback(async () => {
    if (!token) return;
    setCampaignLoading(true);
    try {
      const response = await api.get('/api/advertising/platform-admin/campaigns', {
        headers: { Authorization: 'Bearer ' + token },
        params: { limit: 100, offset: 0, ...(campaignFilter === 'all' ? {} : { status_filter: campaignFilter }) },
      });
      setCampaigns(response.data.items || []);
      setCampaignTotal(response.data.total || 0);
    } catch (e: any) {
      setError(e.response?.data?.detail || 'Could not load campaigns.');
    } finally {
      setCampaignLoading(false);
    }
  }, [api, token, campaignFilter]);

  useEffect(() => {
    if (token && page === 'campaigns') {
      void loadCampaigns();
      void loadApprovedAdvertisers();
    }
  }, [token, page, campaignFilter, loadCampaigns, loadApprovedAdvertisers]);

  const loadReports = useCallback(async () => {
    if (!token) return;
    setReportLoading(true);
    setError('');
    try {
      const response = await api.get('/api/advertising/platform-admin/campaign-reports', {
        headers: { Authorization: 'Bearer ' + token },
      });
      const reports = response.data.items || [];
      setReportItems(reports.map((item: any) => ({
        ...item.campaign,
        impressions: item.impressions,
        clicks: item.clicks,
        ctr: item.ctr,
      })));
    } catch (e: any) {
      setError(e.response?.data?.detail || 'Could not load campaign performance reports.');
    } finally {
      setReportLoading(false);
    }
  }, [api, token]);

  useEffect(() => {
    if (token && page === 'reports') void loadReports();
  }, [token, page, loadReports]);

  const createCampaign = async () => {
    setError(''); setNotice('');
    if (!campaignForm.advertiser_id || !campaignForm.name.trim() || !campaignForm.objective.trim() ||
        !campaignForm.headline.trim() || !campaignForm.body.trim() || !campaignForm.placements.length) {
      setError('Complete all required campaign fields and select at least one placement.');
      return;
    }
    if (campaignForm.end_date < campaignForm.start_date) {
      setError('The campaign end date must be on or after its start date.');
      return;
    }
    if (campaignForm.creative_type !== 'text' && !campaignForm.creative_url.trim()) {
      setError('Add a creative URL for image or video campaigns.');
      return;
    }
    setCampaignBusy('create');
    try {
      await api.post('/api/advertising/platform-admin/campaigns', {
        ...campaignForm,
        budget: Number(campaignForm.budget),
        creative_url: campaignForm.creative_url.trim() || null,
      }, { headers: { Authorization: 'Bearer ' + token } });
      setShowCampaignForm(false);
      setNotice('Campaign created successfully as a draft.');
      await loadCampaigns();
    } catch (e: any) {
      setError(e.response?.data?.detail || 'Campaign could not be created.');
    } finally {
      setCampaignBusy('');
    }
  };

  const updateCampaignStatus = async (campaign: Campaign, status: string) => {
    setCampaignBusy(campaign.id); setError(''); setNotice('');
    try {
      await api.patch('/api/advertising/platform-admin/campaigns/' + campaign.id + '/status',
        { status, reason: 'Updated through the Clubvel Advertising Management Portal.' },
        { headers: { Authorization: 'Bearer ' + token } });
      setNotice(campaign.name + ' status updated.');
      await loadCampaigns();
    } catch (e: any) {
      setError(e.response?.data?.detail || 'Campaign status could not be changed.');
    } finally {
      setCampaignBusy('');
    }
  };

  const signOut = async () => {
    closeAdvertiser();
    try { await api.post('/api/advertising/platform-admin/logout', {}, { headers: { Authorization: 'Bearer ' + token } }); } catch {}
    setToken(''); setItems([]); setTotal(0); setAdminName('');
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
        <Pressable onPress={() => setPage("overview")} style={page === "overview" ? styles.sideItemActive : styles.sideItem}><Text style={styles.sideIcon}>▦</Text>{!compact && <Text style={styles.sideItemText}>Overview</Text>}</Pressable>
        <Pressable onPress={() => setPage("advertisers")} style={page === "advertisers" ? styles.sideItemActive : styles.sideItem}><Text style={styles.sideIcon}>▤</Text>{!compact && <Text style={styles.sideItemText}>Advertisers</Text>}</Pressable>
        <Pressable onPress={() => setPage("campaigns")} style={page === "campaigns" ? styles.sideItemActive : styles.sideItem}><Text style={styles.sideIcon}>▣</Text>{!compact && <Text style={styles.sideItemText}>Campaigns</Text>}</Pressable>
        <Pressable onPress={() => setPage("reports")} style={page === "reports" ? styles.sideItemActive : styles.sideItem}><Text style={styles.sideIcon}>▥</Text>{!compact && <Text style={styles.sideItemText}>Reports</Text>}</Pressable>
        <View style={styles.sideDivider} />
        <Text style={styles.sideSection}>MANAGEMENT</Text>
        <View style={styles.sideItem}><Text style={styles.sideIcon}>⚙</Text>{!compact && <Text style={styles.sideItemText}>Settings</Text>}</View>
        <View style={styles.sideBottom}><Text style={styles.adminInitial}>{adminName.slice(0,1).toUpperCase()}</Text>{!compact && <View style={{ flex: 1 }}><Text style={styles.adminName}>{adminName}</Text><Text style={styles.adminRole}>Platform administrator</Text></View>}<Pressable onPress={signOut}><Text style={styles.signOut}>↪</Text></Pressable></View>
      </View>
      <ScrollView style={styles.mainScroll} contentContainerStyle={styles.mainContent}>
        <View style={styles.topbar}><View><Text style={styles.breadcrumb}>Clubvel / Platform</Text><Text style={styles.pageTitle}>{page === "campaigns" ? "Campaigns" : page === "reports" ? "Campaign Performance" : page === "advertisers" ? "Advertisers" : "Overview"}</Text></View><View style={styles.topRight}><View style={styles.environment}><View style={styles.environmentDot} /><Text style={styles.environmentText}>STAGING</Text></View><Text style={styles.topDate}>{new Date().toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' })}</Text></View></View>
        {page === 'reports' ? (
          <View>
            <View style={styles.welcomeRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.welcomeTitle}>Campaign performance</Text>
                <Text style={styles.bodyMuted}>Measure campaign reach and engagement across Clubvel placements.</Text>
              </View>
              <ActionButton label={reportLoading ? 'Refreshing…' : '↻ Refresh'} onPress={loadReports} tone="outline" disabled={reportLoading} />
            </View>
            {error ? <Text accessibilityRole="alert" style={styles.errorBanner}>{error}</Text> : null}
            <View style={[styles.statsGrid, compact && styles.statsGridCompact]}>
              {[
                { label: 'Impressions', value: reportItems.reduce((sum, item) => sum + Number(item.impressions || 0), 0).toLocaleString('en-ZA'), note: 'Ads displayed' },
                { label: 'Clicks', value: reportItems.reduce((sum, item) => sum + Number(item.clicks || 0), 0).toLocaleString('en-ZA'), note: 'Recorded interactions' },
                { label: 'Click-through rate', value: (() => {
                  const impressions = reportItems.reduce((sum, item) => sum + Number(item.impressions || 0), 0);
                  const clicks = reportItems.reduce((sum, item) => sum + Number(item.clicks || 0), 0);
                  return impressions ? ((clicks / impressions) * 100).toFixed(2) + '%' : '0.00%';
                })(), note: 'Clicks ÷ impressions', highlight: true },
                { label: 'Campaigns reported', value: reportItems.length.toLocaleString('en-ZA'), note: 'Including campaigns with no activity' },
              ].map((stat, index) => (
                <View key={stat.label} style={[styles.statCard, stat.highlight && styles.statHighlight, compact && styles.statCardCompact]}>
                  <Text style={styles.statLabel}>{stat.label}</Text>
                  <Text style={styles.statValue}>{stat.value}</Text>
                  <Text style={styles.statNote}>{stat.note}</Text>
                  <View style={[styles.statAccent, index === 2 && styles.statAccentMustard]} />
                </View>
              ))}
            </View>
            <View style={styles.sectionHeader}>
              <View><Text style={styles.sectionTitle}>Campaign results</Text><Text style={styles.bodyMuted}>Impressions, clicks and engagement by campaign.</Text></View>
              <Text style={styles.resultCount}>{reportItems.length} campaigns</Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
              <Pressable onPress={() => setReportAdvertiser('all')} style={[styles.filterChip, reportAdvertiser === 'all' && styles.filterChipActive]}>
                <Text style={[styles.filterText, reportAdvertiser === 'all' && styles.filterTextActive]}>All advertisers</Text>
              </Pressable>
              {[...new Map(reportItems.map(item => [item.advertiser_id, item.advertiser_name])).entries()].map(([id, name]) => (
                <Pressable key={id} onPress={() => setReportAdvertiser(id)} style={[styles.filterChip, reportAdvertiser === id && styles.filterChipActive]}>
                  <Text style={[styles.filterText, reportAdvertiser === id && styles.filterTextActive]}>{name}</Text>
                </Pressable>
              ))}
            </ScrollView>
            <View style={styles.tableCard}>
              <View style={styles.tableHead}>
                <Text style={[styles.tableHeadText, { flex: 2.2 }]}>CAMPAIGN</Text>
                <Text style={[styles.tableHeadText, { flex: 1.5 }]}>ADVERTISER</Text>
                <Text style={[styles.tableHeadText, { flex: 0.9 }]}>IMPRESSIONS</Text>
                <Text style={[styles.tableHeadText, { flex: 0.7 }]}>CLICKS</Text>
                <Text style={[styles.tableHeadText, { flex: 0.8 }]}>CTR</Text>
              </View>
              {reportLoading && !reportItems.length ? <ActivityIndicator color={COLOURS.charcoal} style={{ padding: 28 }} /> :
                reportItems.filter(item => reportAdvertiser === 'all' || item.advertiser_id === reportAdvertiser).length ?
                  reportItems.filter(item => reportAdvertiser === 'all' || item.advertiser_id === reportAdvertiser).map(item => (
                    <View key={item.id} style={styles.tableRow}>
                      <View style={{ flex: 2.2, minWidth: 125 }}>
                        <Text style={styles.orgName}>{item.name}</Text>
                        <Text style={styles.orgSub}>{dateLabel(item.start_date)} – {dateLabel(item.end_date)}</Text>
                      </View>
                      <Text style={[styles.tableCell, { flex: 1.5 }]}>{item.advertiser_name}</Text>
                      <Text style={[styles.tableCell, { flex: 0.9 }]}>{Number(item.impressions || 0).toLocaleString('en-ZA')}</Text>
                      <Text style={[styles.tableCell, { flex: 0.7 }]}>{Number(item.clicks || 0).toLocaleString('en-ZA')}</Text>
                      <Text style={[styles.tableCell, { flex: 0.8, fontWeight: '800', color: COLOURS.charcoal }]}>{Number(item.ctr || 0).toFixed(2)}%</Text>
                    </View>
                  )) :
                  <View style={styles.emptyState}>
                    <Text style={styles.emptyTitle}>No campaign activity to report</Text>
                    <Text style={styles.bodyMuted}>Campaign performance will appear here as approved campaigns receive impressions and clicks.</Text>
                  </View>}
            </View>
            <Text style={styles.footerNote}>Performance is based on recorded campaign impression and click events. Member identities are not included in these reports.</Text>
          </View>
        ) : page === 'campaigns' ? (
          <View>
            <View style={styles.welcomeRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.welcomeTitle}>Campaign management</Text>
                <Text style={styles.bodyMuted}>Create and manage financial-services campaigns across Clubvel placements.</Text>
              </View>
              <ActionButton label="＋  New campaign" onPress={() => setShowCampaignForm(true)} tone="mustard" />
              <ActionButton label="↻ Refresh" onPress={loadCampaigns} tone="outline" disabled={campaignLoading} />
            </View>
            {error ? <Text accessibilityRole="alert" style={styles.errorBanner}>{error}</Text> : null}
            {notice ? <Text style={styles.noticeBanner}>{notice}</Text> : null}
            <View style={styles.statsGrid}>
              {[
                ['Campaigns', campaignTotal],
                ['Drafts', campaigns.filter(x => x.status === 'draft').length],
                ['Approved', campaigns.filter(x => x.status === 'approved').length],
                ['Paused', campaigns.filter(x => x.status === 'paused').length],
              ].map(([label, value]) => <View key={String(label)} style={styles.statCard}><Text style={styles.statLabel}>{label}</Text><Text style={styles.statValue}>{value}</Text></View>)}
            </View>
            <View style={styles.sectionHeader}>
              <View><Text style={styles.sectionTitle}>Campaigns</Text><Text style={styles.bodyMuted}>Review status, advertiser and campaign dates.</Text></View>
              <Text style={styles.resultCount}>{campaignTotal} records</Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
              {['all', 'draft', 'approved', 'paused', 'rejected', 'completed'].map(value =>
                <Pressable key={value} onPress={() => setCampaignFilter(value)} style={[styles.filterChip, campaignFilter === value && styles.filterChipActive]}>
                  <Text style={[styles.filterText, campaignFilter === value && styles.filterTextActive]}>{value === 'all' ? 'All campaigns' : value.charAt(0).toUpperCase() + value.slice(1)}</Text>
                </Pressable>
              )}
            </ScrollView>
            <View style={styles.tableCard}>
              <View style={styles.tableHead}>
                <Text style={[styles.tableHeadText, { flex: 2 }]}>CAMPAIGN</Text>
                <Text style={[styles.tableHeadText, { flex: 1.5 }]}>ADVERTISER</Text>
                <Text style={[styles.tableHeadText, { flex: 1 }]}>DATES</Text>
                <Text style={[styles.tableHeadText, { flex: 0.8 }]}>BUDGET</Text>
                <Text style={[styles.tableHeadText, { flex: 1 }]}>STATUS</Text>
              </View>
              {campaignLoading && !campaigns.length ? <ActivityIndicator color={COLOURS.charcoal} style={{ padding: 28 }} /> :
                campaigns.length ? campaigns.map(c => {
                  const sc = statusColour(c.status);
                  return <View key={c.id} style={styles.tableRow}>
                    <View style={{ flex: 2, minWidth: 130 }}><Text style={styles.orgName}>{c.name}</Text><Text style={styles.orgSub}>{c.objective}</Text></View>
                    <Text style={[styles.tableCell, { flex: 1.5 }]}>{c.advertiser_name}</Text>
                    <Text style={[styles.tableCell, { flex: 1 }]}>{dateLabel(c.start_date)} – {dateLabel(c.end_date)}</Text>
                    <Text style={[styles.tableCell, { flex: 0.8 }]}>{c.currency} {Number(c.budget).toLocaleString('en-ZA')}</Text>
                    <View style={{ flex: 1, gap: 7 }}>
                      <View style={[styles.statusPill, { backgroundColor: sc.bg }]}><Text style={[styles.statusText, { color: sc.fg }]}>{c.status}</Text></View>
                      {c.status === 'draft' ? <ActionButton label="Approve" tone="mustard" disabled={campaignBusy === c.id} onPress={() => updateCampaignStatus(c, 'approved')} /> : null}
                      {c.status === 'draft' ? <ActionButton label="Reject" tone="outline" disabled={campaignBusy === c.id} onPress={() => updateCampaignStatus(c, 'rejected')} /> : null}
                      {c.status === 'approved' ? <ActionButton label="Pause" tone="outline" disabled={campaignBusy === c.id} onPress={() => updateCampaignStatus(c, 'paused')} /> : null}
                      {c.status === 'paused' ? <ActionButton label="Resume" tone="mustard" disabled={campaignBusy === c.id} onPress={() => updateCampaignStatus(c, 'resumed')} /> : null}
                    </View>
                  </View>;
                }) : <View style={styles.emptyState}><Text style={styles.emptyTitle}>No campaigns yet</Text><Text style={styles.bodyMuted}>Create a campaign for an approved advertiser to get started.</Text></View>}
            </View>
          </View>
        ) : (
        <View>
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
            return <View key={ad.id} style={styles.tableRow}><View style={{ flex: 2.2, minWidth: 140 }}><Text style={styles.orgName}>{ad.organization_name}</Text><Text style={styles.orgSub}>{ad.country} · {ad.legal_name}</Text></View><Text style={styles.tableCell}>{ad.advertiser_type === 'bank' ? 'Bank' : ad.advertiser_type === 'insurer' ? 'Insurer' : 'Other FSI'}</Text><Text style={styles.tableCell}>{dateLabel(ad.created_at)}</Text><View style={{ flex: 1 }}><View style={[styles.statusPill, { backgroundColor: sc.bg }]}><Text style={[styles.statusText, { color: sc.fg }]}>{ad.status}</Text></View></View><Pressable style={styles.viewAction} onPress={() => openAdvertiser(ad)}><Text style={styles.viewActionText}>View →</Text></Pressable></View>;
          }) : <View style={styles.emptyState}><Text style={styles.emptyTitle}>No advertisers in this view</Text><Text style={styles.bodyMuted}>New applications will appear here when submitted.</Text></View>}
        </View>
        <Text style={styles.footerNote}>Clubvel Advertising Platform · Staging environment · Member services remain separate.</Text>
        </View>
        )}
      </ScrollView>
      {showCampaignForm ? <View style={styles.modalBackdrop}><ScrollView style={{ width: '100%', maxWidth: 700, maxHeight: '92%' }} contentContainerStyle={styles.detailCard}>
        <View style={styles.detailHeader}>
          <View style={{ flex: 1 }}><Text style={styles.eyebrow}>NEW ADVERTISING CAMPAIGN</Text><Text style={styles.detailTitle}>Campaign details</Text><Text style={styles.bodyMuted}>New campaigns are saved as drafts for review.</Text></View>
          <Pressable onPress={() => setShowCampaignForm(false)}><Text style={styles.closeButton}>✕</Text></Pressable>
        </View>
        <Text style={styles.fieldLabel}>Approved advertiser *</Text>
        <View style={styles.formOptions}>{approvedAdvertisers.map(ad =>
          <Pressable key={ad.id} onPress={() => setCampaignForm(f => ({ ...f, advertiser_id: ad.id, country: ad.country }))} style={[styles.formOption, campaignForm.advertiser_id === ad.id && styles.formOptionActive]}>
            <Text style={styles.formOptionText}>{ad.organization_name}</Text>
          </Pressable>)}
          {!approvedAdvertisers.length ? <Text style={styles.bodyMuted}>No approved advertisers are available. Approve an advertiser before creating a campaign.</Text> : null}
        </View>
        {([
          ['Campaign name', 'name'], ['Objective', 'objective'], ['Headline', 'headline'], ['Body copy', 'body'],
          ['Creative URL (required for image/video)', 'creative_url'], ['Start date (YYYY-MM-DD)', 'start_date'],
          ['End date (YYYY-MM-DD)', 'end_date'], ['Budget', 'budget'], ['Currency', 'currency'], ['Country code', 'country'],
        ] as const).map(([label, key]) => <View key={key}>
          <Text style={styles.fieldLabel}>{label}{['name','objective','headline','body'].includes(key) ? ' *' : ''}</Text>
          <TextInput value={campaignForm[key]} onChangeText={value => setCampaignForm(f => ({ ...f, [key]: value }))} style={styles.input} placeholder={label} />
        </View>)}
        <Text style={styles.fieldLabel}>Creative type</Text>
        <View style={styles.formOptions}>{(['image','video','text'] as const).map(value =>
          <Pressable key={value} onPress={() => setCampaignForm(f => ({ ...f, creative_type: value }))} style={[styles.formOption, campaignForm.creative_type === value && styles.formOptionActive]}>
            <Text style={styles.formOptionText}>{value.toUpperCase()}</Text>
          </Pressable>)}</View>
        <Text style={styles.fieldLabel}>Placements *</Text>
        <View style={styles.formOptions}>{PLACEMENTS.map(([value, label]) =>
          <Pressable key={value} onPress={() => setCampaignForm(f => ({ ...f, placements: f.placements.includes(value) ? f.placements.filter(x => x !== value) : [...f.placements, value] }))} style={[styles.formOption, campaignForm.placements.includes(value) && styles.formOptionActive]}>
            <Text style={styles.formOptionText}>{campaignForm.placements.includes(value) ? '✓  ' : ''}{label}</Text>
          </Pressable>)}</View>
        <View style={styles.detailActions}>
          <ActionButton label="Cancel" tone="outline" onPress={() => setShowCampaignForm(false)} />
          <ActionButton label={campaignBusy === 'create' ? 'Creating…' : 'Save as draft'} tone="mustard" disabled={campaignBusy === 'create'} onPress={createCampaign} />
        </View>
      </ScrollView></View> : null}
      {selected ? <View style={styles.modalBackdrop}><View style={[styles.detailCard, compact && styles.detailCardCompact]}><View style={styles.detailHeader}><View style={{ flex: 1 }}><Text style={styles.eyebrow}>ADVERTISER PROFILE</Text><Text style={styles.detailTitle}>{selected.organization_name}</Text><Text style={styles.bodyMuted}>{selected.legal_name}</Text></View><Pressable onPress={() => closeAdvertiser()} disabled={credentialBusy}><Text style={styles.closeButton}>✕</Text></Pressable></View><View style={styles.detailGrid}>{[['Advertiser type', selected.advertiser_type],['Registration number', selected.registration_number],['Contact person', selected.contact_name],['Email', selected.email],['Phone', selected.phone],['Country', selected.country],['Website', selected.website || '—'],['Submitted', dateLabel(selected.created_at)],['Reviewed', dateLabel(selected.reviewed_at)],['Portal access', selected.has_portal_access ? 'Provisioned' : 'Not provisioned'],['Review note', selected.review_reason || '—']].map(([label, value]) => <View key={label} style={styles.detailField}><Text style={styles.detailLabel}>{label}</Text><Text selectable style={styles.detailValue}>{value}</Text></View>)}</View>{selected.status === 'approved' ? <View style={{ borderTopWidth: 1, borderTopColor: COLOURS.line, paddingTop: 16, marginTop: 12 }}>
          <Text style={styles.sectionTitle}>Advertiser portal access</Text>
          <Text style={styles.bodyMuted}>{selected.has_portal_access ? 'Portal access is already provisioned. Setting a new password will revoke existing advertiser sessions.' : 'Set an initial password to enable this approved advertiser to sign in.'}</Text>
          <Text style={styles.fieldLabel}>{selected.has_portal_access ? 'New password' : 'Initial password'}</Text>
          <TextInput value={credentialPassword} onChangeText={setCredentialPassword} style={styles.input} placeholder="At least 12 characters" secureTextEntry={!showCredentialPassword} maxLength={128} autoCapitalize="none" autoCorrect={false} editable={!credentialBusy} />
          <Pressable onPress={() => setShowCredentialPassword(value => !value)} disabled={credentialBusy} style={{ alignSelf: 'flex-start', paddingVertical: 6 }}><Text style={styles.bodyMuted}>{showCredentialPassword ? 'Hide password' : 'Show password'}</Text></Pressable>
          <Text style={styles.fieldLabel}>Confirm password</Text>
          <TextInput value={credentialConfirm} onChangeText={setCredentialConfirm} style={styles.input} placeholder="Enter the password again" secureTextEntry maxLength={128} autoCapitalize="none" autoCorrect={false} editable={!credentialBusy} />
          <Text style={styles.bodyMuted}>The password is not emailed. Share it with the advertiser using a secure channel.</Text>
          <View style={{ alignItems: 'flex-end', marginTop: 12 }}>
            <ActionButton label={credentialBusy ? 'Saving…' : selected.has_portal_access ? 'Reset portal password' : 'Set up portal access'} tone="mustard" disabled={credentialBusy || busyId === selected.id} onPress={() => provisionAdvertiserAccess(selected)} />
          </View>
        </View> : null}<View style={styles.detailActions}><ActionButton label="Close" onPress={() => closeAdvertiser()} tone="outline" disabled={credentialBusy} />{selected.status === 'pending' ? <><ActionButton label="Reject" onPress={() => changeStatus(selected, 'rejected')} tone="outline" disabled={busyId === selected.id} /><ActionButton label={busyId === selected.id ? 'Approving…' : 'Approve advertiser'} onPress={() => changeStatus(selected, 'approved')} tone="mustard" disabled={busyId === selected.id} /></> : selected.status === 'approved' ? <ActionButton label="Suspend account" onPress={() => changeStatus(selected, 'suspended')} tone="outline" disabled={busyId === selected.id} /> : null}</View></View></View> : null}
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
  formOptions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  formOption: { borderWidth: 1, borderColor: COLOURS.line, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 9, backgroundColor: '#fff' },
  formOptionActive: { borderColor: COLOURS.charcoal, backgroundColor: '#F8F3E2' },
  formOptionText: { color: COLOURS.charcoal, fontSize: 11, fontWeight: '700' },
});
