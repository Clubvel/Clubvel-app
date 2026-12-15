import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Pressable, RefreshControl, ActivityIndicator, Alert, Modal, Image, TextInput, Platform, KeyboardAvoidingView } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '../../contexts/AuthContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ProfilePhotoViewer from '../../components/ProfilePhotoViewer';
import ProfilePhotoFrame from '../../components/ProfilePhotoFrame';
import { clubGreeting } from '../../services/clubGreeting';
import ClubvelSpotlight from '../../components/ClubvelSpotlight';
import BrandedBanner from '../../components/BrandedBanner';
import { AdBanner } from '../../components/AdBanner';
import { Colors } from '../../constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import axios from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';

interface Club {
  id: string;
  name: string;
  group_photo?: string | null;
  member_count?: number | null;
  monthly_contribution: number;
  group_type?: string;
  contribution_mode?: string;
  target_amount_per_member?: number | null;
  status: string;
  status_label: string;
  role: 'member' | 'admin' | 'treasurer';
}

interface DashboardData {
  user: {
    id: string;
    full_name: string;
    first_name: string;
  };
  summary: {
    total_saved: number;
    confirmed_collected?: number | null;
    confirmed_collected_availability?: "AVAILABLE" | "UNAVAILABLE";
    active_clubs: number;
    days_until_next_claim: number | null;
    overdue_contributions: number;
    upcoming_payments: number;
    upcoming_payout_amount?: number;
    claims_count: number;
  };
  clubs: Club[];
}

interface PendingInvitation {
  id: string;
  group_id: string;
  group_name: string;
  invited_by_name?: string;
  intended_role?: 'member' | 'admin';
  status?: 'pending' | 'accepting';
  expires_at: string;
}

export default function MemberHomeScreen() {
  const { user, token, logout } = useAuth();
  const accountInsets = useSafeAreaInsets();
  const [administrationExpanded, setAdministrationExpanded] = useState(false);
  const [quickActionsExpanded, setQuickActionsExpanded] = useState(false);
  const router = useRouter();
  const [photoExpanded, setPhotoExpanded] = useState(false);
  const [storedDashboardData, setDashboardData] = useState<DashboardData | null>(null);
  const [storedLoading, setLoading] = useState(true);
  const [storedDashboardError, setDashboardError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [groupType, setGroupType] = useState('savings');
  const [monthlyContribution, setMonthlyContribution] = useState('');
  const [paymentDueDate, setPaymentDueDate] = useState('25');
  const [storedInvitations, setStoredInvitations] = useState<PendingInvitation[]>([]);
  const [acceptingInvitation, setAcceptingInvitation] = useState<string | null>(null);
  const [showInvitations, setShowInvitations] = useState(false);
  const [invitationsLoading, setInvitationsLoading] = useState(false);
  const [invitationsError, setInvitationsError] = useState<string | null>(null);

  const API_URL = process.env.EXPO_PUBLIC_BACKEND_URL;
  const sessionKey = JSON.stringify([API_URL, user?.id, token]);
  const latestSession = useRef(sessionKey);
  latestSession.current = sessionKey;
  const [clubList, setClubList] = useState({ owner: sessionKey, expanded: false });
  const clubsExpanded = clubList.owner === sessionKey && clubList.expanded;
  const [dashboardOwner, setDashboardOwner] = useState<string | null>(null);
  const [errorOwner, setErrorOwner] = useState<string | null>(null);
  const dashboardData = dashboardOwner === sessionKey ? storedDashboardData : null;
  const dashboardError = errorOwner === sessionKey ? storedDashboardError : null;
  const latestDashboard = useRef(dashboardData); latestDashboard.current = dashboardData;
  const loading = storedLoading || (!dashboardData && !dashboardError);
  const [invitationOwner, setInvitationOwner] = useState<string | null>(null);
  const pendingInvitations = invitationOwner === sessionKey ? storedInvitations : [];
  const setPendingInvitations = useCallback((invitations: PendingInvitation[]) => {
    setStoredInvitations(invitations);
    setInvitationOwner(sessionKey);
  }, [sessionKey]);
  useEffect(() => {
    setDashboardData(null);
    setDashboardOwner(null);
    setDashboardError(null);
    setErrorOwner(null);
    setLoading(true);
    setRefreshing(false);
    setStoredInvitations([]);
    setInvitationOwner(null);
    setShowInvitations(false);
    setInvitationsError(null);
    setInvitationsLoading(false);
    setAcceptingInvitation(null);
    setShowProfileMenu(false);
    setAdministrationExpanded(false);
    setShowDeleteModal(false);
    setShowCreateGroup(false);
    setPhotoExpanded(false);
  }, [sessionKey]);
  const homeScrollRef = useRef<ScrollView | null>(null);
  const [homeScrollY, setHomeScrollY] = useState(0);
  const [homeViewportHeight, setHomeViewportHeight] = useState(0);
  const dashboardRequest = useRef(0);
  const dashboardInFlight = useRef<{ key: string; promise: Promise<void> } | null>(null);

  const handleLogout = async () => {
    setShowProfileMenu(false);

    if (Platform.OS === 'web') {
      const confirmed = window.confirm('Are you sure you want to sign out?');
      if (!confirmed) return;

      await logout();
      router.replace('/auth');
      return;
    }

    Alert.alert(
      'Sign Out',
      'Are you sure you want to sign out?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign Out',
          style: 'destructive',
          onPress: async () => {
            await logout();
            router.replace('/auth');
          },
        },
      ]
    );
  };

  const handleDeleteAccount = async () => {
    setDeleting(true);
    try {
      await axios.delete(`${API_URL}/api/user/delete-account`, {
        headers: { Authorization: `Bearer ${token}` }, timeout: 15000,
        data: {
          user_id: user?.id,
          confirmation: 'DELETE'
        }
      });
      
      // Clear local storage
      await AsyncStorage.clear();
      
      // Show success message and redirect
      Alert.alert(
        'Account Deleted',
        'Your personal information has been deleted. Financial records have been anonymized for group accounting purposes.',
        [
          {
            text: 'OK',
            onPress: () => {
              logout();
              router.replace('/');
            },
          },
        ]
      );
    } catch (error: any) {
      console.error('Error deleting account:', error);
      Alert.alert(
        'Error',
        error.response?.data?.detail || 'Failed to delete account. Please try again.'
      );
    } finally {
      setDeleting(false);
      setShowDeleteModal(false);
    }
  };

  const fetchDashboard = useCallback((force = false) => {
    if (!user?.id || !token) return Promise.resolve();
    const key = JSON.stringify([API_URL, user.id, token]);
    if (latestSession.current !== key) return Promise.resolve();
    if (!force && dashboardInFlight.current?.key === key) {
      return dashboardInFlight.current.promise;
    }
    const request = ++dashboardRequest.current;
    const promise = (async () => {
      try {
        setDashboardError(null);
        const dashboardPromise = axios.get(`${API_URL}/api/member/dashboard/${user.id}`, {
          headers: { Authorization: `Bearer ${token}` }, timeout: 15000,
        });
        // Invitations must not block an otherwise ready dashboard.
        const invitationsPromise = axios.get(`${API_URL}/api/invitations/pending/${user.id}`, {
          headers: { Authorization: `Bearer ${token}` }, timeout: 15000,
        }).then(response => {
          if (request === dashboardRequest.current && latestSession.current === key) setPendingInvitations(response.data.invitations || []);
        }).catch(() => {
          if (request === dashboardRequest.current && latestSession.current === key) setInvitationsError('Could not refresh invitations. Open invitations to retry.');
        });
        try {
          const response = await dashboardPromise;
          if (request === dashboardRequest.current && latestSession.current === key) { setDashboardData(response.data); setDashboardOwner(key); }
        } catch (error: any) {
          if (request === dashboardRequest.current && latestSession.current === key) { setDashboardError(error.response?.status === 409 ? 'Your contribution totals are unavailable because payment records need checking. Please contact your group administrator.' : 'Could not refresh your dashboard.'); setErrorOwner(key); }
          console.error('Error fetching dashboard:', error);
        } finally {
          if (request === dashboardRequest.current && latestSession.current === key) { setLoading(false); setRefreshing(false); }
        }
        await invitationsPromise;
      } finally {
        if (request === dashboardRequest.current && latestSession.current === key) dashboardInFlight.current = null;
      }
    })();
    dashboardInFlight.current = { key, promise };
    return promise;
  }, [API_URL, user?.id, token, setPendingInvitations]);

  useFocusEffect(useCallback(() => {
    void fetchDashboard();
    return () => {
      homeScrollRef.current?.scrollTo({ y: 0, animated: false });
      setQuickActionsExpanded(false);
      setClubList({ owner: latestSession.current, expanded: false });
      setAdministrationExpanded(false);
      setShowProfileMenu(false);
    };
  }, [fetchDashboard]));

  const onRefresh = () => {
    if (latestSession.current !== sessionKey) return;
    setRefreshing(true);
    void fetchDashboard(true);
  };

  const navigateToProfile = () => {
    setShowProfileMenu(false);
    router.push('/(member)/profile');
  };

  const navigateToSupport = () => {    setShowProfileMenu(false);
    router.push('/(member)/support');
  };

  const navigateToPrivacy = () => {
    setShowProfileMenu(false);
    router.push('/(member)/privacy');
  };

  const navigateToNotifications = () => {
    setShowProfileMenu(false);
    router.push('/(member)/notifications');
  };

  const openClub = (club: Club) => {
    if (latestSession.current !== sessionKey || !latestDashboard.current?.clubs.some(current => current.id === club.id)) return;
    router.push({ pathname: '/club/[id]', params: { id: club.id, from: 'member' } });
  };
  const openAdministration = (club: Club) => {
    if (latestSession.current !== sessionKey || !latestDashboard.current?.clubs.some(current => current.id === club.id && ['admin', 'treasurer'].includes(current.role))) return;
    router.push({ pathname: '/(treasurer)/dashboard', params: { groupId: club.id } });
  };

  const createGroup = async () => {
    if (!user?.id || !token) {
      Alert.alert('Sign in required', 'Please sign in again before creating a group.');
      return;
    }

    const amount = Number(monthlyContribution);
    const dueDate = Number(paymentDueDate);

    if (
      !groupName.trim() ||
      !Number.isFinite(amount) ||
      amount < 0 ||
      !Number.isInteger(dueDate) ||
      dueDate < 1 ||
      dueDate > 31
    ) {
      Alert.alert(
        'Check the details',
        'Enter a group name, a valid contribution amount, and a payment due date from 1 to 31.'
      );
      return;
    }

    setCreatingGroup(true);
    try {
      const response = await axios.post(`${API_URL}/api/groups/create`, {
        group_name: groupName.trim(),
        group_type: groupType,
        monthly_contribution: amount,
        payment_due_date: dueDate,
        admin_user_id: user?.id,
        payment_reference_prefix: groupName.trim().slice(0, 3).toUpperCase() || 'CLB',
      }, { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 });
      setShowCreateGroup(false);
      setGroupName('');
      setGroupType('savings');
      setMonthlyContribution('');
      setPaymentDueDate('25');
      await fetchDashboard();
      router.push({
        pathname: '/(treasurer)/club-detail',
        params: { id: response.data.group_id, name: response.data.group_name },
      });
    } catch (error: any) {
      Alert.alert('Could not create group', error.response?.data?.detail || 'Please try again.');
    } finally {
      setCreatingGroup(false);
    }
  };

  const openInvitations = async () => {
    if (!user?.id || !token) return;
    const key = sessionKey;
    if (latestSession.current !== key) return;
    const request = dashboardRequest.current;
    setShowInvitations(true);
    setInvitationsLoading(true);
    setInvitationsError(null);
    try {
      const response = await axios.get(`${API_URL}/api/invitations/pending/${user?.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (request === dashboardRequest.current && latestSession.current === key) setPendingInvitations(response.data.invitations || []);
    } catch (error: any) {
      if (latestSession.current === key && request === dashboardRequest.current) setInvitationsError(error.response?.data?.detail || 'Could not load invitations. Please try again.');
    } finally {
      if (latestSession.current === key && request === dashboardRequest.current) setInvitationsLoading(false);
    }
  };

  const acceptInvitation = async (invitation: PendingInvitation) => {
    const key = sessionKey;
    if (latestSession.current !== key) return;
    ++dashboardRequest.current;
    dashboardInFlight.current = null;
    setAcceptingInvitation(invitation.id);
    try {
      const response = await axios.post(`${API_URL}/api/invitations/accept`, {
        invitation_id: invitation.id,
        user_id: user?.id,
      }, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (latestSession.current !== key) return;
      await fetchDashboard(true);
      if (latestSession.current !== key) return;
      if (invitation.intended_role === 'admin') {
        const active = response.data.admin_access === true;
        Alert.alert(active ? 'Admin invitation accepted' : 'Invitation processed',
          active ? `You are now an Admin of ${invitation.group_name}.`
            : 'This invitation has been processed, but it does not currently grant you Admin access.');
      } else {
        Alert.alert('Group joined', `You are now a member of ${invitation.group_name}.`);
      }
    } catch (error: any) {
      if (latestSession.current !== key) return;
      void fetchDashboard(true);
      Alert.alert('Could not accept invitation', error.response?.data?.detail || 'Please try again.');
    } finally {
      if (latestSession.current === key) setAcceptingInvitation(null);
    }
  };

  const declineInvitation = async (invitation: PendingInvitation) => {
    const key = sessionKey;
    if (latestSession.current !== key) return;
    ++dashboardRequest.current;
    dashboardInFlight.current = null;
    setAcceptingInvitation(invitation.id);
    try {
      await axios.post(`${API_URL}/api/invitations/decline`, {
        invitation_id: invitation.id, user_id: user?.id,
      }, { headers: { Authorization: `Bearer ${token}` } });
      if (latestSession.current !== key) return;
      await fetchDashboard(true);
      if (latestSession.current !== key) return;
      Alert.alert('Invitation declined', 'No membership or Admin access was granted.');
    } catch (error: any) {
      if (latestSession.current !== key) return;
      void fetchDashboard(true);
      Alert.alert('Could not decline invitation', error.response?.data?.detail || 'Please try again.');
    } finally { if (latestSession.current === key) setAcceptingInvitation(null); }
  };


  return (
    <View style={{ flex: 1 }}>
      <ProfilePhotoViewer visible={photoExpanded} photoUri={user?.profile_photo} displayName={user?.full_name} onClose={() => setPhotoExpanded(false)} />
        {/* Header */}
        <View style={[styles.header, { paddingTop: Math.max(accountInsets.top, 16) }]}>
          <View style={styles.headerTitleRow}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Open profile menu" onPress={() => setShowProfileMenu(true)} style={styles.headerSide}>
              <Ionicons name="menu-outline" size={32} color={Colors.primary} />
            </TouchableOpacity>
          </View>
          <View style={styles.welcomeRow}>
            <TouchableOpacity
              style={styles.avatarButton}
              accessibilityRole="button"
              accessibilityLabel="Expand profile photo"
              onPress={() => user?.profile_photo ? setPhotoExpanded(true) : setShowProfileMenu(true)}
            >
              <ProfilePhotoFrame size={148}>{user?.profile_photo ? (
                <Image source={{ uri: user.profile_photo }} style={styles.avatarImage} resizeMode="cover" />
              ) : (
                <View style={styles.avatar}>
                  <Ionicons name="person" size={44} color={Colors.white} />
                </View>
              )}</ProfilePhotoFrame>
            </TouchableOpacity>
            <View style={styles.greetingBlock}>
              <Text style={styles.greeting}>{clubGreeting().replace(/!$/, ',')}</Text>
              <Text style={styles.greetingName}>{(user?.full_name?.trim() || '').split(/\s+/).filter(Boolean)[0] || ''}</Text>
              {!!(user?.full_name?.trim() || '').split(/\s+/).filter(Boolean).slice(1).join(' ') && (
                <Text style={styles.greetingName}>{(user?.full_name?.trim() || '').split(/\s+/).filter(Boolean).slice(1).join(' ')}</Text>
              )}
            </View>
          </View>
          <View style={styles.headerDivider} />
          <View style={styles.headerDateRow}>
            <Text style={styles.headerDate}>{new Date().toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' })}</Text>
            <Text style={styles.headerClubsLabel}>Your Clubs</Text>
          </View>
        </View>
      <ScrollView
        ref={homeScrollRef}
        style={styles.container}
        onLayout={(event) => setHomeViewportHeight(event.nativeEvent.layout.height)}
        onScroll={(event) => setHomeScrollY(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={100}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
        }
      >
        {!!dashboardError && !!dashboardData && <Text accessibilityRole="alert">{dashboardError} Pull down to refresh.</Text>}
      {loading ? <View style={styles.loadingContainer}><ActivityIndicator size="large" color={Colors.primary} /><Text>Loading clubs…</Text></View> : dashboardError && !dashboardData ?
        <View style={styles.loadingContainer}><Text>{dashboardError}</Text><TouchableOpacity onPress={() => { setLoading(true); void fetchDashboard(); }}><Text>Retry</Text></TouchableOpacity></View> : (<>
      {/* Clubs & Stokvels — preserve the full mustard panel in both states */}
      <View style={{ backgroundColor: '#E4C447', paddingHorizontal: 20, paddingTop: 8, paddingBottom: 2 }}>
        <Text accessibilityRole="button" onPress={() => setQuickActionsExpanded(value => !value)} style={{ color: '#26352D', fontSize: 15, fontWeight: '400', letterSpacing: 1.1 }}>Clubs &amp; Stokvels</Text>
        <View style={{ height: 104, alignItems: 'center', justifyContent: 'center' }}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={quickActionsExpanded ? 'Close club actions' : 'Open club actions'}
            accessibilityState={{ expanded: quickActionsExpanded }}
            onPress={() => setQuickActionsExpanded(value => !value)}
            style={{ height: 100, width: 100, alignItems: 'center', justifyContent: 'center' }}
          >
            {quickActionsExpanded ? (
              <>
                <View style={{ position: 'absolute', width: 44, height: 4, backgroundColor: '#26352D', transform: [{ rotate: '45deg' }] }} />
                <View style={{ position: 'absolute', width: 44, height: 4, backgroundColor: '#26352D', transform: [{ rotate: '-45deg' }] }} />
              </>
            ) : (
              <>
                <View style={{ position: 'absolute', width: 44, height: 4, backgroundColor: '#26352D' }} />
                <View style={{ position: 'absolute', width: 4, height: 44, backgroundColor: '#26352D' }} />
              </>
            )}
          </TouchableOpacity>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 3 }}>
          <Text accessibilityRole="button" onPress={() => setQuickActionsExpanded(value => !value)} style={{ color: '#26352D', fontSize: 14, fontWeight: '400', letterSpacing: 1 }}>{quickActionsExpanded ? 'SELECT AN OPTION' : 'TAP TO MANAGE'}</Text>
          <Text accessibilityRole="button" onPress={() => setQuickActionsExpanded(value => !value)} style={{ color: '#26352D', fontSize: 14, fontWeight: '400', letterSpacing: 1 }}>{quickActionsExpanded ? 'CLOSE MENU' : '3 OPTIONS'}</Text>
        </View>
      </View>
      <Modal
        visible={quickActionsExpanded}
        transparent
        animationType="fade"
        onRequestClose={() => setQuickActionsExpanded(false)}
        statusBarTranslucent
      >
        <Pressable
          style={{ flex: 1, backgroundColor: 'rgba(30,35,42,0.94)', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 12 }}
          onPress={() => setQuickActionsExpanded(false)}
        >
          <Pressable
            onPress={() => {}}
            style={{ width: '100%', maxWidth: 440, backgroundColor: '#FFF8E8', borderRadius: 20, padding: 16, borderWidth: 2, borderColor: '#343A40', elevation: 12, shadowColor: '#000000', shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.25, shadowRadius: 12 }}
          >
            <View style={{ minHeight: 54, backgroundColor: '#0F5257', borderRadius: 12, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <Text style={{ color: '#FFFFFF', fontSize: 17, fontWeight: '800' }}>Clubs &amp; Stokvels</Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Close club actions"
                onPress={() => setQuickActionsExpanded(false)}
                style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: '#DD6542', alignItems: 'center', justifyContent: 'center' }}
              >
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => { setQuickActionsExpanded(false); if (latestSession.current === sessionKey) setClubList({ owner: sessionKey, expanded: true }); }}
                style={{ flex: 1, minHeight: 124, borderRadius: 16, backgroundColor: '#DD6542', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, paddingVertical: 12 }}
              >
                <Ionicons name="people-outline" size={29} color="#FFFFFF" />
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700', textAlign: 'center', marginTop: 10 }}>My Clubs &amp; Stokvels</Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => { setQuickActionsExpanded(false); setShowCreateGroup(true); }}
                style={{ flex: 1, minHeight: 124, borderRadius: 16, backgroundColor: '#66708A', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, paddingVertical: 12 }}
              >
                <View style={{ width: 38, height: 38, borderRadius: 19, borderWidth: 2, borderColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}>
                  <Ionicons name="add" size={27} color="#FFFFFF" />
                </View>
                <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '800', textAlign: 'center', marginTop: 8 }}>Create</Text>
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700', textAlign: 'center' }}>Club/Stokvel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                onPress={() => { setQuickActionsExpanded(false); openInvitations(); }}
                style={{ flex: 1, minHeight: 124, borderRadius: 16, backgroundColor: '#CA374B', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, paddingVertical: 12 }}
              >
                <Ionicons name="person-add-outline" size={29} color="#FFFFFF" />
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700', textAlign: 'center', marginTop: 10 }}>Join a Club/Stokvel</Text>
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
        <Modal
          visible={clubsExpanded}
          transparent
          animationType="fade"
          onRequestClose={() => setClubList({ owner: sessionKey, expanded: false })}
        >
          <View style={styles.clubPopupOverlay}>
            <View style={styles.clubPopupCard}>
              <View style={styles.clubPopupHeader}>
                <Text style={styles.clubPopupTitle}>My Clubs & Stokvels</Text>
                <TouchableOpacity
                  onPress={() => setClubList({ owner: sessionKey, expanded: false })}
                  accessibilityRole="button"
                  accessibilityLabel="Close clubs"
                  style={styles.clubPopupClose}
                >
                  <Ionicons name="close" size={24} color="#FFFFFF" />
                </TouchableOpacity>
              </View>
              <ScrollView
                style={{ flexShrink: 1 }}
                contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 20, paddingBottom: 8 }}
                showsVerticalScrollIndicator
                nestedScrollEnabled
              >
            {pendingInvitations.length > 0 && (
              <View style={styles.invitationsSection}>
                <Text style={styles.invitationsTitle}>Pending Invitations</Text>
                {pendingInvitations.map(invitation => (
                  <View key={invitation.id} style={styles.invitationCard}>
                    <View style={styles.invitationInfo}>
                      <Text style={styles.invitationGroup}>{invitation.intended_role === 'admin' ? 'Invitation to become an Admin of ' : 'Invitation to join '}{invitation.group_name}</Text>
                      <Text style={styles.invitationFrom}>{invitation.invited_by_name ? `Invited by ${invitation.invited_by_name}` : 'Group invitation'}</Text>
                    </View>
                    <TouchableOpacity style={styles.acceptButton} onPress={() => declineInvitation(invitation)} disabled={acceptingInvitation === invitation.id}><Text style={styles.acceptButtonText}>Decline</Text></TouchableOpacity>
                    <TouchableOpacity style={styles.acceptButton} onPress={() => acceptInvitation(invitation)} disabled={acceptingInvitation === invitation.id}>
                      {acceptingInvitation === invitation.id ? <ActivityIndicator size="small" color={Colors.white} /> : <Text style={styles.acceptButtonText}>Accept</Text>}
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            )}
            <View>
              {dashboardData?.clubs?.length ? dashboardData.clubs.map(club => (
                <View key={club.id} style={{ borderBottomWidth: 1, borderBottomColor: 'rgba(38,53,45,0.2)', paddingVertical: 8 }}>
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Open ${club.name}`} style={styles.clubListEntry} onPress={() => { if (latestSession.current !== sessionKey) return; setClubList({ owner: sessionKey, expanded: false }); if (['admin', 'treasurer'].includes(club.role)) openAdministration(club); else openClub(club); }}>
                    <View style={styles.clubListImage}>{club.group_photo ? <Image source={{ uri: club.group_photo }} resizeMode="cover" style={styles.clubListImage} /> : <Text style={{ color: Colors.primary }}>{club.name.trim().charAt(0).toUpperCase()}</Text>}</View>                    <View style={{ flex: 1, minWidth: 0 }}><Text style={styles.clubListName}>{club.name}</Text><Text style={styles.clubMetaText}>{club.role === 'admin' ? 'Admin' : club.role === 'treasurer' ? 'Treasurer' : 'Member'} · {typeof club.member_count === 'number' && Number.isInteger(club.member_count) && club.member_count > 0 ? `${club.member_count} members` : 'Member count unavailable'}</Text></View>
                    <Ionicons name="chevron-forward" size={18} color="#26352D" />
                  </TouchableOpacity>
                  {(club.role === 'admin' || club.role === 'treasurer') && <View style={styles.clubActions}>
                    <TouchableOpacity style={styles.clubAdministration} onPress={() => { setClubList({ owner: sessionKey, expanded: false }); openAdministration(club); }}><Text style={styles.clubAdministrationText}>Admin dashboard</Text></TouchableOpacity>
                    <TouchableOpacity style={styles.clubMemberAction} onPress={() => { setClubList({ owner: sessionKey, expanded: false }); openClub(club); }}><Text style={styles.clubMemberText}>View as member</Text></TouchableOpacity>
                  </View>}
                </View>
              )) : <View style={styles.clubPopupEmptyState}><Text style={styles.emptyStateText}>No clubs yet</Text><Text style={styles.emptyStateSubtext}>Create a Stokvel, Social Club or Society Group, or join one through an invitation.</Text></View>}
            </View>
              </ScrollView>
            </View>
          </View>
        </Modal>

      {/* Advertising placements */}
      <BrandedBanner placement="member_home" />
      <ClubvelSpotlight
        placement="member_home"
        scrollY={homeScrollY}
        viewportHeight={homeViewportHeight}
      />
     </>)}
    </ScrollView>

    {/* Member Account Panel */}
    <Modal
      visible={showProfileMenu}
      transparent={true}
      animationType="fade"
      onRequestClose={() => setShowProfileMenu(false)}
    >
      <View style={styles.modalOverlay}>
        <TouchableOpacity
          style={StyleSheet.absoluteFillObject}
          activeOpacity={1}
          onPress={() => setShowProfileMenu(false)}
          accessibilityRole="button"
          accessibilityLabel="Close account panel backdrop"
        />
        <View style={styles.dropdownMenu} accessibilityViewIsModal>
          <View style={[styles.accountToolbar, { paddingTop: Math.max(accountInsets.top, 8) }]}>
            <View style={{ flex: 1 }} />
            <TouchableOpacity style={styles.accountClose} onPress={() => setShowProfileMenu(false)} accessibilityRole="button" accessibilityLabel="Close account panel">
              <Ionicons name="close" size={26} color="#26352D" />
            </TouchableOpacity>
          </View>
          <ScrollView key={administrationExpanded ? "administration" : "account"} style={styles.accountScroll} contentContainerStyle={styles.accountContent}>
            <View style={styles.dropdownHeaderBlock}>
              <View style={styles.dropdownHeader}>
              <TouchableOpacity style={styles.dropdownAvatarButton} onPress={() => { if (user?.profile_photo) { setShowProfileMenu(false); setPhotoExpanded(true); } }} accessibilityRole="button" accessibilityLabel="View full-size profile photo">
              <ProfilePhotoFrame size={148}>{user?.profile_photo ? (
                <Image source={{ uri: user.profile_photo }} style={styles.dropdownAvatar} resizeMode="cover" />
              ) : (
                <View style={styles.dropdownAvatar}>
                  <Text style={styles.dropdownAvatarText}>{(user?.full_name || '').trim().charAt(0).toUpperCase() || '?'}</Text>
                </View>
              )}</ProfilePhotoFrame>
              </TouchableOpacity>
              <View style={styles.dropdownUserInfo}>
                <Text style={styles.dropdownHello}>Hello</Text>
                <Text style={styles.dropdownUserName}>{user?.full_name || ""}</Text>
              </View>
              </View>
              <View style={styles.accountHeaderDivider} />
              <View style={styles.accountHeaderDateRow}>
                <Text style={styles.accountHeaderDate}>{new Date().toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' })}</Text>
                <Text style={styles.accountHeaderLabel}>ACCOUNT</Text>
              </View>
            </View>
            {administrationExpanded ? <>
              <TouchableOpacity style={styles.dropdownItem} accessibilityRole="button" accessibilityLabel="Back to account menu" onPress={() => setAdministrationExpanded(false)}>
                <Ionicons name="arrow-back" size={24} color={Colors.primary} /><Text style={styles.dropdownItemText}>Back to account menu</Text>
              </TouchableOpacity>
              <Text style={[styles.dropdownItemText, { paddingHorizontal: 24, paddingVertical: 12 }]}>Choose a club to administer</Text>
            {dashboardData?.clubs.filter(club => club.role === 'admin' || club.role === 'treasurer').map(club => (
              <TouchableOpacity key={club.id} style={styles.dropdownItem} accessibilityRole="button" accessibilityLabel={`Administer ${club.name}`} onPress={() => {
                if (latestSession.current !== sessionKey || !latestDashboard.current?.clubs.some(current => current.id === club.id && (current.role === 'admin' || current.role === 'treasurer'))) return;
                setShowProfileMenu(false);
                setAdministrationExpanded(false);
                router.push({ pathname: '/(treasurer)/dashboard', params: { groupId: club.id } });
              }}>
                <Ionicons name="people-outline" size={24} color={Colors.accent} />
                <Text style={styles.dropdownItemText}>{club.name}</Text>
                <Ionicons name="chevron-forward" size={18} color={Colors.textSecondary} />
              </TouchableOpacity>
            ))}
            </> : <>
            <View style={styles.dropdownDivider} />
            <TouchableOpacity style={styles.dropdownItem} onPress={navigateToProfile} accessibilityRole="button" accessibilityLabel="My Profile">
              <Ionicons name="person-outline" size={24} color={Colors.textPrimary} />
              <View style={styles.dropdownItemCopy}>
                <Text style={styles.dropdownItemText}>My Profile</Text>
                <Text style={styles.dropdownDescription}>Photo, personal details and account</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={Colors.textSecondary} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.dropdownItem} onPress={navigateToNotifications} accessibilityRole="button" accessibilityLabel="Notification Preferences">
              <Ionicons name="notifications-outline" size={24} color={Colors.textPrimary} />
              <View style={styles.dropdownItemCopy}>
                <Text style={styles.dropdownItemText}>Notification Preferences</Text>
                <Text style={styles.dropdownDescription}>Choose which Clubvel alerts you receive</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={Colors.textSecondary} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.dropdownItem} onPress={navigateToPrivacy} accessibilityRole="button" accessibilityLabel="Privacy Policy">
              <Ionicons name="shield-checkmark-outline" size={24} color={Colors.textPrimary} />
              <View style={styles.dropdownItemCopy}>
                <Text style={styles.dropdownItemText}>Privacy Policy</Text>
                <Text style={styles.dropdownDescription}>How Clubvel protects your information</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={Colors.textSecondary} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.dropdownItem} onPress={navigateToSupport} accessibilityRole="button" accessibilityLabel="Contact Us">
              <Ionicons name="help-circle-outline" size={24} color={Colors.textPrimary} />
              <View style={styles.dropdownItemCopy}>
                <Text style={styles.dropdownItemText}>Contact Us</Text>
                <Text style={styles.dropdownDescription}>Get help with Clubvel</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={Colors.textSecondary} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.dropdownItem} onPress={() => { setShowProfileMenu(false); router.push('/(member)/about'); }} accessibilityRole="button" accessibilityLabel="About Clubvel">
              <Ionicons name="information-circle-outline" size={24} color={Colors.textPrimary} />
              <View style={styles.dropdownItemCopy}>
                <Text style={styles.dropdownItemText}>About Clubvel</Text>
                <Text style={styles.dropdownDescription}>Information about Clubvel</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={Colors.textSecondary} />
            </TouchableOpacity>
            {dashboardData?.clubs.some(club => club.role === 'admin' || club.role === 'treasurer') && <TouchableOpacity style={styles.dropdownItem} accessibilityRole="button" accessibilityLabel="Club administration" onPress={() => {
              if (latestSession.current !== sessionKey) return;
              setAdministrationExpanded(true);
            }}>
              <Ionicons name="settings-outline" size={24} color={Colors.textPrimary} />
              <View style={styles.dropdownItemCopy}><Text style={styles.dropdownItemText}>Club administration</Text><Text style={styles.dropdownDescription}>Open your authorised club dashboard</Text></View>
              <Ionicons name="chevron-forward" size={18} color={Colors.textSecondary} />
            </TouchableOpacity>}
            <View style={styles.dropdownDivider} />
            <TouchableOpacity
              style={styles.dropdownItem}
              onPress={() => { setShowProfileMenu(false); setShowDeleteModal(true); }}
              accessibilityRole="button"
              accessibilityLabel="Delete My Account"
            >
              <Ionicons name="trash-outline" size={24} color={Colors.statusLate} />
              <Text style={[styles.dropdownItemText, styles.accountDeleteText]}>Delete My Account</Text>
            </TouchableOpacity>
            </>}
          </ScrollView>
          <View style={[styles.accountFooter, { paddingBottom: Math.max(accountInsets.bottom, 12) }]}>            <TouchableOpacity style={styles.dropdownItemLogout} onPress={handleLogout} accessibilityRole="button" accessibilityLabel="Sign Out">
              <Ionicons name="log-out-outline" size={24} color={Colors.statusLate} />
              <Text style={styles.dropdownItemTextLogout}>Sign Out</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>

    {/* Delete Account Confirmation Modal */}
    <Modal
      visible={showDeleteModal}
      transparent={true}
      animationType="fade"
      onRequestClose={() => setShowDeleteModal(false)}
    >
      <View style={styles.deleteModalOverlay}>
        <View style={styles.deleteModalContent}>
          <View style={styles.deleteModalIcon}>
            <Ionicons name="warning" size={48} color={Colors.statusLate} />
          </View>
          
          <Text style={styles.deleteModalTitle}>Delete Your Account?</Text>
          
          <Text style={styles.deleteModalText}>
            Are you sure? This will permanently delete your personal information. Financial records required for group accounting may be retained.
          </Text>
          
          <View style={styles.deleteModalButtons}>
            <TouchableOpacity 
              style={styles.deleteModalCancelBtn}
              onPress={() => setShowDeleteModal(false)}
              disabled={deleting}
            >
              <Text style={styles.deleteModalCancelText}>Cancel</Text>
            </TouchableOpacity>
            
            <TouchableOpacity 
              style={[styles.deleteModalDeleteBtn, deleting && styles.deleteModalBtnDisabled]}
              onPress={handleDeleteAccount}
              disabled={deleting}
            >
              {deleting ? (
                <ActivityIndicator size="small" color={Colors.white} />
              ) : (
                <Text style={styles.deleteModalDeleteText}>Delete My Account</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>

    <Modal visible={showCreateGroup} transparent animationType="fade" onRequestClose={() => setShowCreateGroup(false)}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.createGroupOverlay}
      >
        <View style={styles.createGroupCard}>
          <View style={styles.createGroupHeader}>
            <Text style={styles.createGroupTitle}>Create a Club</Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Close Create a Club"
              style={styles.createGroupClose}
              onPress={() => setShowCreateGroup(false)}
              disabled={creatingGroup}
            >
              <Ionicons name="close" size={22} color={Colors.white} />
            </TouchableOpacity>
          </View>
          <ScrollView
            style={styles.createGroupScroll}
            contentContainerStyle={styles.createGroupScrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={true}
          >
          <Text style={styles.formHelp}>You will be the admin of this group only.</Text>
          <Text style={styles.inputLabel}>Group Name *</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g. Family Savings Group"
            value={groupName}
            onChangeText={setGroupName}
          />

          <Text style={styles.inputLabel}>Group Type</Text>
          <View style={styles.typeSelector}>
            {['savings', 'burial', 'investment', 'grocery', 'social', 'travel'].map((type) => (
              <TouchableOpacity
                key={type}
                style={[styles.typeButton, groupType === type && styles.typeButtonActive]}
                onPress={() => setGroupType(type)}
              >
                <Text style={[styles.typeButtonText, groupType === type && styles.typeButtonTextActive]}>
                  {type.charAt(0).toUpperCase() + type.slice(1)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.inputLabel}>Monthly Contribution (R) *</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g. R500"
            keyboardType="decimal-pad"
            value={monthlyContribution}
            onChangeText={setMonthlyContribution}
          />

          <Text style={styles.inputLabel}>Payment Due Date (Day of Month)</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g. 25"
            keyboardType="numeric"
            maxLength={2}
            value={paymentDueDate}
            onChangeText={setPaymentDueDate}
          />

          <View style={styles.formActions}>
            <TouchableOpacity style={styles.cancelButton} onPress={() => setShowCreateGroup(false)} disabled={creatingGroup}>
              <Text style={styles.cancelButtonText}>Cancel</Text>
            </TouchableOpacity>            <TouchableOpacity style={styles.submitButton} onPress={createGroup} disabled={creatingGroup}>
              {creatingGroup ? <ActivityIndicator color={Colors.white} /> : <Text style={styles.submitButtonText}>Create</Text>}
            </TouchableOpacity>
          </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>

    <Modal visible={showInvitations} transparent animationType="fade" onRequestClose={() => setShowInvitations(false)}>
      <View style={styles.invitationsOverlay}>
        <View style={styles.invitationsCard}>
          <View style={styles.invitationsHeader}>
            <View style={styles.invitationInfo}>
              <Text style={styles.joinPopupTitle}>Join a Club</Text>
              <Text style={styles.invitationsSubtitle}>Accept an invitation sent to your Clubvel phone number.</Text>
            </View>
            <TouchableOpacity
              onPress={() => setShowInvitations(false)}
              accessibilityRole="button"
              accessibilityLabel="Close invitations"
              style={styles.invitationsClose}
            >
              <Ionicons name="close" size={22} color={Colors.white} />
            </TouchableOpacity>
          </View>
          <ScrollView
            style={styles.invitationsScroll}
            contentContainerStyle={styles.invitationsScrollContent}
            nestedScrollEnabled
            showsVerticalScrollIndicator
          >

          {invitationsLoading ? (
            <ActivityIndicator style={styles.invitationModalStatus} color={Colors.accent} />
          ) : invitationsError ? (
            <View style={styles.invitationEmptyState}>
              <Text style={styles.invitationEmptyTitle}>Invitations unavailable</Text>
              <Text style={styles.invitationEmptyText}>{invitationsError}</Text>
              <TouchableOpacity style={styles.retryButton} onPress={openInvitations}>
                <Text style={styles.retryButtonText}>Try Again</Text>
              </TouchableOpacity>
            </View>
          ) : pendingInvitations.length === 0 ? (
            <View style={styles.invitationEmptyState}>
              <Ionicons name="mail-open-outline" size={44} color={Colors.textMuted} />
              <Text style={styles.invitationEmptyTitle}>No pending invitations</Text>
              <Text style={styles.invitationEmptyText}>
                Ask a group admin to invite the phone number on your Clubvel account, then check again here.
              </Text>
              <TouchableOpacity style={styles.retryButton} onPress={openInvitations}>
                <Text style={styles.retryButtonText}>Check Again</Text>
              </TouchableOpacity>
            </View>
          ) : (
            pendingInvitations.map((invitation) => (
              <View key={invitation.id} style={styles.invitationCard}>
                <View style={styles.invitationInfo}>
                  <Text style={styles.invitationGroup}>
                    {invitation.intended_role === 'admin' ? 'Invitation to become an Admin of ' : 'Invitation to join '}{invitation.group_name}
                  </Text>
                  <Text style={styles.invitationFrom}>
                    {invitation.invited_by_name ? `Invited by ${invitation.invited_by_name}` : 'Group invitation'}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.acceptButton}
                  onPress={() => declineInvitation(invitation)}
                  disabled={acceptingInvitation === invitation.id || invitation.status === 'accepting'}
                >
                  <Text style={styles.acceptButtonText}>Decline</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.acceptButton}
                  onPress={() => acceptInvitation(invitation)}
                  disabled={acceptingInvitation === invitation.id}
                >
                  {acceptingInvitation === invitation.id
                    ? <ActivityIndicator size="small" color={Colors.white} />
                    : <Text style={styles.acceptButtonText}>Accept</Text>}
                </TouchableOpacity>
              </View>
            ))
          )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.lightBackground,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.lightBackground,
  },
  header: {
    backgroundColor: '#D9D9D9',
    paddingBottom: 8,
    paddingHorizontal: 20,
  },
  headerTitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', minHeight: 44 },
  headerSide: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  welcomeRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12 },
  brandName: { flex: 1, minWidth: 0, fontSize: 16, fontWeight: '700', color: '#26352D', textAlign: 'left' },
  greetingBlock: { flex: 1, minWidth: 0, justifyContent: 'center' },
  greeting: { fontSize: 25, lineHeight: 31, fontWeight: '400', color: '#4A4A4A' },
  greetingName: { fontSize: 25, lineHeight: 31, fontWeight: '700', color: '#000000', marginTop: 2 },
  headerDivider: { height: 1, backgroundColor: 'rgba(38,53,45,0.16)', marginTop: 10 },
  headerDateRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 8 },
  headerDate: { fontSize: 10, color: '#26352D', fontWeight: '700', letterSpacing: 1 },
  headerClubsLabel: { fontSize: 10, color: '#26352D', fontWeight: '700', letterSpacing: 1 },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  logoutButton: {
    padding: 4,
  },
  avatarText: {
    fontSize: 20,
    fontWeight: 'bold',
    color: Colors.white,
  },
  summaryContainer: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingTop: 16,
    gap: 16,
  },
  summaryCard: {
    flex: 1,
    backgroundColor: Colors.white,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
  },
  summaryLabel: {
    fontSize: 12,
    color: Colors.textSecondary,
    marginBottom: 4,
  },
  summaryValue: {
    fontSize: 20,
    fontWeight: 'bold',
    color: Colors.textPrimary,
  },
  overdueText: {
    color: Colors.statusLate,
  },
  section: {
    paddingHorizontal: 16,
    paddingTop: 24,
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: Colors.textPrimary,
    marginBottom: 16,
  },
  clubImage: { width: 56, height: 56, borderRadius: 28, backgroundColor: Colors.iceBlue, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  clubCard: {
    backgroundColor: Colors.white,
    padding: 14,
    borderRadius: 18,
    elevation: 1,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    marginBottom: 12,
  },
  clubListHeader: { backgroundColor: Colors.signInAction, borderColor: Colors.signInAction, borderWidth: 1, borderRadius: 12, padding: 16, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12 },
  clubListTitle: { color: Colors.primary, fontSize: 18, fontWeight: '600', flex: 1, minWidth: 0 },
  clubList: { maxHeight: 360, marginTop: 8 }, clubListItem: { borderBottomWidth: 1, borderBottomColor: Colors.cardBorder, paddingVertical: 8 },
  clubListEntry: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 8 },
  clubListImage: { width: 40, height: 40, borderRadius: 20, backgroundColor: Colors.iceBlue, alignItems: 'center', justifyContent: 'center' },
  clubListName: { color: Colors.textPrimary, fontSize: 16, fontWeight: '400', flexShrink: 1 },
  clubCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    rowGap: 8,
  },
  clubActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  clubAdministration: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 12, minHeight: 48, borderRadius: 8, backgroundColor: '#343A40', flexGrow: 1 },
  clubAdministrationText: { color: Colors.white, fontWeight: '600', flexShrink: 1 },
  clubMemberAction: { minHeight: 48, padding: 12, justifyContent: 'center' },
  clubMemberText: { color: Colors.primary, fontWeight: '600' },
  clubInfo: {
    flex: 1,
    marginRight: 12,
  },
  clubNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 8,
  },
  clubName: {
    fontSize: 18,
    fontWeight: 'bold',
    color: Colors.textPrimary,
  },
  adminBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.corporateBlue,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    gap: 4,
  },
  adminBadgeText: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.white,
  },
  clubMeta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 4,
  },
  clubMetaText: {
    fontSize: 14,
    color: Colors.textSecondary,
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: 48,
  },
  clubPopupEmptyState: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 32,
  },
  emptyStateText: {
    fontSize: 18,
    fontWeight: '600',
    color: Colors.textPrimary,
    marginTop: 16,
  },
  emptyStateSubtext: {
    fontSize: 14,
    color: Colors.textSecondary,
    marginTop: 4,
  },
  adContainer: {
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 32,
  },
  adLabel: {
    fontSize: 10,
    color: Colors.textMuted,
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  adCard: {    backgroundColor: Colors.iceBlue,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
  },
  adTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: Colors.textPrimary,
    marginBottom: 4,
  },
  adBody: {
    fontSize: 14,
    color: Colors.textSecondary,
  },
  logo: {
    width: 120,
    height: 36,
  },
  logoText: {
    fontSize: 23,
    fontWeight: '400',
    color: Colors.white,
    letterSpacing: 1,
  },
  avatarButton: {
    padding: 4,
    flexShrink: 0,
  },
  avatar: {
    width: 148,
    height: 148,
    borderRadius: 74,
    backgroundColor: Colors.primary,
    justifyContent: 'center',
    alignItems: 'center', },
  avatarImage: {
    width: 148,
    height: 148,
    borderRadius: 74,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: Colors.white,
    alignItems: 'stretch',
  },
  dropdownMenu: {
    backgroundColor: Colors.white,
    width: '100%',
    flex: 1,
    overflow: 'hidden',
  },
  accountToolbar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingLeft: 16, paddingRight: 12, paddingVertical: 4, gap: 12,
    backgroundColor: '#D9D9D9',
  },
  accountClose: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  accountScroll: { flex: 1, minHeight: 0 },
  accountFooter: { backgroundColor: Colors.white, borderTopWidth: 1, borderTopColor: Colors.cardBorder },
  accountContent: { paddingBottom: 24 },
  dropdownHeaderBlock: {
    backgroundColor: '#D9D9D9',
    paddingHorizontal: 20,
    paddingBottom: 8,
  },
  dropdownHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingTop: 12,
    paddingBottom: 8,
  },
  accountHeaderDivider: {
    height: 1,
    backgroundColor: 'rgba(38,53,45,0.16)',
    marginTop: 10,
  },
  accountHeaderDateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 8,
  },
  accountHeaderDate: {
    fontSize: 10,
    color: '#26352D',
    fontWeight: '700',
    letterSpacing: 1,
  },
  accountHeaderLabel: {
    fontSize: 10,
    color: '#26352D',
    fontWeight: '700',
    letterSpacing: 1,
  },
  dropdownAvatarButton: { width: 148, height: 148, flexShrink: 0 },
  dropdownAvatar: {
    width: 148,
    height: 148,
    borderRadius: 74,
    backgroundColor: Colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  dropdownAvatarText: { fontSize: 40, fontWeight: 'bold', color: Colors.white },
  dropdownUserInfo: { flex: 1, minWidth: 0, justifyContent: 'center' },
  dropdownHello: { fontSize: 25, lineHeight: 31, fontWeight: '400', color: '#4A4A4A', textAlign: 'left' },
  dropdownUserName: { fontSize: 25, lineHeight: 31, fontWeight: '700', color: '#000000', textAlign: 'left' },
  dropdownUserRole: { fontSize: 15, color: '#4A4A4A', marginTop: 6, textAlign: 'left' },
  dropdownDivider: { height: 1, backgroundColor: Colors.cardBorder, marginHorizontal: 24 },
  dropdownItem: {
    flexDirection: 'row', alignItems: 'center', minHeight: 52,
    paddingVertical: 12, paddingHorizontal: 24, gap: 12,
  },
  dropdownItemCopy: { flex: 1, minWidth: 0 },
  dropdownItemText: { fontSize: 17, fontWeight: '600', color: Colors.textPrimary, flexShrink: 1 },
  dropdownDescription: { fontSize: 13, color: Colors.textSecondary, marginTop: 4 },
  dropdownItemLogout: {
    flexDirection: 'row', alignItems: 'center', minHeight: 52,
    paddingVertical: 12, paddingHorizontal: 24, gap: 12,
  },
  dropdownItemTextLogout: { fontSize: 17, color: Colors.statusLate, fontWeight: '600', flexShrink: 1 },
  accountDeleteText: { color: Colors.statusLate, fontSize: 15 },
  // Delete Account Modal Styles
  deleteModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  deleteModalContent: {
    backgroundColor: Colors.white,
    borderRadius: 20,
    padding: 24,
    width: '100%',
    maxWidth: 340,
    alignItems: 'center',
  },
  deleteModalIcon: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: Colors.errorSurface,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 20,
  },
  deleteModalTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: Colors.textPrimary,
    marginBottom: 12,
    textAlign: 'center',
  },
  deleteModalText: {
    fontSize: 15,
    color: Colors.textSecondary,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 24,
  },
  deleteModalButtons: {
    flexDirection: 'row',
    gap: 12,
    width: '100%',
  },
  deleteModalCancelBtn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: Colors.lightBackground,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Colors.cardBorder,
  },
  deleteModalCancelText: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.textPrimary,
  },
  deleteModalDeleteBtn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: Colors.statusLate,
    alignItems: 'center',
  },
  deleteModalDeleteText: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.white,
  },
  deleteModalBtnDisabled: {
    opacity: 0.6,
  },
  invitationsSection: { gap: 10, marginBottom: 18 },
  invitationsTitle: { color: Colors.textPrimary, fontSize: 16, fontWeight: '700' },
  invitationCard: {
    alignItems: 'center', backgroundColor: Colors.white, borderColor: Colors.cardBorder,
    borderRadius: 12, borderWidth: 1, flexDirection: 'row', padding: 14,
  },
  invitationInfo: { flex: 1 },
  invitationGroup: { color: Colors.textPrimary, fontSize: 16, fontWeight: '700' },
  invitationFrom: { color: Colors.textSecondary, fontSize: 13, marginTop: 3 },
  invitationModalHeader: { alignItems: 'flex-start', flexDirection: 'row', gap: 12 },
  invitationModalStatus: { marginVertical: 32 },
  invitationEmptyState: { alignItems: 'center', paddingHorizontal: 12, paddingVertical: 24 },
  invitationEmptyTitle: { color: Colors.textPrimary, fontSize: 17, fontWeight: '700', marginTop: 10 },
  invitationEmptyText: { color: Colors.textSecondary, fontSize: 14, lineHeight: 20, marginTop: 6, textAlign: 'center' },
  retryButton: { borderColor: Colors.accent, borderRadius: 9, borderWidth: 1, marginTop: 18, paddingHorizontal: 18, paddingVertical: 10 },
  retryButtonText: { color: Colors.accent, fontSize: 14, fontWeight: '700' },
  acceptButton: {
    alignItems: 'center', backgroundColor: Colors.primary, borderRadius: 9,
    justifyContent: 'center', minHeight: 38, minWidth: 76, paddingHorizontal: 14,
  },
  acceptButtonText: { color: Colors.white, fontSize: 14, fontWeight: '700' },
  primaryActions: { flexDirection: 'row', gap: 12, marginTop: 16 },
  createButton: {
    flex: 1, minWidth: 0, minHeight: 104, borderWidth: 1, borderColor: Colors.cardBorder, alignItems: 'center', backgroundColor: Colors.white, borderRadius: 12,
    flexDirection: 'column', gap: 8, justifyContent: 'center', paddingVertical: 14,
  },
  createButtonText: { color: Colors.primary, fontSize: 15, fontWeight: '400' },
  inviteButton: {
    flex: 1, minWidth: 0, minHeight: 104, alignItems: 'center', backgroundColor: Colors.white, borderColor: Colors.cardBorder,
    borderRadius: 12, borderWidth: 1, flexDirection: 'column', gap: 8,
    justifyContent: 'center', paddingVertical: 14,
  },
  inviteButtonText: { color: Colors.primary, fontSize: 15, fontWeight: '400' },
  clubPopupOverlay: {
    flex: 1,
    backgroundColor: 'rgba(30,35,42,0.94)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 30,
  },
  clubPopupCard: {
    width: '92%',
    maxWidth: 560,
    height: '75%',
    minHeight: '55%',
    maxHeight: '88%',
    backgroundColor: '#FFF8E8',
    borderRadius: 20,
    borderWidth: 3,
    borderColor: '#343A40',
    padding: 0,
    overflow: 'hidden',
  },
  clubPopupHeader: {
    minHeight: 56,
    backgroundColor: '#0F5257',
    marginTop: 10,
    marginHorizontal: 10,
    borderRadius: 12,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  clubPopupTitle: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '700',
    flex: 1,
  },
  clubPopupClose: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#C96B45',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 12,
  },
  createGroupOverlay: {
    flex: 1,
    backgroundColor: 'rgba(30,35,42,0.94)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 28,
  },
  createGroupCard: {
    width: '92%',
    maxWidth: 560,
    height: '75%',
    minHeight: '55%',
    maxHeight: '88%',
    backgroundColor: '#FFF8E8',
    borderColor: '#343A40',
    borderWidth: 3,
    borderRadius: 18,
    overflow: 'hidden',
  },
  createGroupHeader: {
    minHeight: 58,
    backgroundColor: '#0F5257',
    marginTop: 10,
    marginHorizontal: 10,
    borderRadius: 12,
    marginBottom: 10,
    paddingLeft: 18,
    paddingRight: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  createGroupTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    flex: 1,
  },
  createGroupClose: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#C96B45',
    alignItems: 'center',
    justifyContent: 'center',
  },
  createGroupScroll: { flex: 1 },
  createGroupScrollContent: {
    padding: 20,
    paddingBottom: 24,
  },
  invitationsOverlay: {
    flex: 1,
    backgroundColor: 'rgba(30,35,42,0.94)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 28,
  },
  invitationsCard: {
    width: '92%',
    maxWidth: 560,
    height: '75%',
    minHeight: '55%',
    maxHeight: '88%',
    backgroundColor: '#FFF8E8',
    borderColor: '#343A40',
    borderWidth: 3,
    borderRadius: 18,
    overflow: 'hidden',
  },
  invitationsHeader: {
    minHeight: 58,
    backgroundColor: '#0F5257',
    marginTop: 10,
    marginHorizontal: 10,
    borderRadius: 12,
    marginBottom: 10,
    paddingLeft: 18,
    paddingRight: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  joinPopupTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
  },
  invitationsSubtitle: {
    color: '#F5EBDD',
    fontSize: 12,
    marginTop: 3,
  },
  invitationsClose: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#C96B45',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 12,
  },
  invitationsScroll: { flex: 1 },
  invitationsScrollContent: {
    padding: 18,
    paddingBottom: 24,
  },
  formOverlay: {
    backgroundColor: 'rgba(0, 0, 0, 0.55)', flex: 1, justifyContent: 'flex-end',
  },
  formCard: {
    backgroundColor: Colors.white, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    padding: 24, paddingBottom: 36, marginBottom: 16,
  },
  formTitle: { color: Colors.textPrimary, fontSize: 22, fontWeight: '700' },
  formHelp: { color: Colors.textSecondary, fontSize: 14, marginBottom: 20, marginTop: 6 },
  inputLabel: { color: Colors.textPrimary, fontSize: 14, fontWeight: '600', marginBottom: 6 },
  input: {
    borderColor: '#C96B45', borderRadius: 10, borderWidth: 1, color: Colors.textPrimary,
    fontSize: 16, marginBottom: 12, paddingHorizontal: 14, paddingVertical: 13,
  },
  typeSelector: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  typeButton: {
    width: '31%',
    alignItems: 'center',
    borderColor: '#C96B45', borderRadius: 18, borderWidth: 1,
    paddingHorizontal: 12, paddingVertical: 8,
  },
  typeButtonActive: { backgroundColor: '#E4C447', borderColor: '#343A40' },
  typeButtonText: { color: '#343A40', fontSize: 13, fontWeight: '600' },
  typeButtonTextActive: { color: '#343A40' },
  formActions: { flexDirection: 'row', gap: 12, marginTop: 8 },
  cancelButton: {
    alignItems: 'center', borderColor: '#C96B45', borderRadius: 10,
    borderWidth: 1, flex: 1, paddingVertical: 14,
  },
  cancelButtonText: { color: Colors.textPrimary, fontSize: 16, fontWeight: '600' },
  submitButton: {
    alignItems: 'center', backgroundColor: '#343A40', borderRadius: 10,
    flex: 1, paddingVertical: 14,
  },
  submitButtonText: { color: Colors.white, fontSize: 16, fontWeight: '700' },
});