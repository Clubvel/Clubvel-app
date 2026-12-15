import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { contributionStatusCounts } from '../../services/contributionStatusCounts';
import { paymentStateLabel, paymentMoney } from '../../services/paymentSummaryRecords';
import ProfilePhotoViewer from '../../components/ProfilePhotoViewer';
import ProfilePhotoFrame from '../../components/ProfilePhotoFrame';
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Image, Alert, ActivityIndicator, Modal, TextInput, KeyboardAvoidingView, Platform, RefreshControl, BackHandler } from 'react-native';
import { Colors } from '../../constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import { StatusPill } from '../../components/StatusPill';
import { useAuth } from '../../contexts/AuthContext';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import ClubvelSpotlight from '../../components/ClubvelSpotlight';
import BrandedBanner from '../../components/BrandedBanner';
import { AdBanner } from '../../components/AdBanner';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import axios from 'axios';

import { generateMemberStatementPDF, sharePDFReport, type MemberStatementData, type MemberStatementClub } from '../../services/pdfReportService';
const validPeriod = (month: unknown, year: unknown) => Number.isInteger(Number(month)) && Number(month) >= 1 && Number(month) <= 12 && Number.isInteger(Number(year)) && Number(year) >= 1 && Number(year) <= 9999;


type MemberReportPeriod = 'weekly' | 'monthly' | 'yearly' | 'custom';
type MemberReportStatus = 'all' | 'confirmed' | 'awaiting_confirmation' | 'proof_declined';

const parseReportDateInput = (value: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
};

const getMemberReportRange = (
  period: MemberReportPeriod,
  startValue: string,
  endValue: string,
  now = new Date()
): { start: Date; end: Date } | null => {
  if (period === 'custom') {
    const start = parseReportDateInput(startValue);
    const end = parseReportDateInput(endValue);
    if (!start || !end || start > end) return null;
    end.setHours(23, 59, 59, 999);
    return { start, end };
  }

  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start);

  if (period === 'weekly') {
    const mondayOffset = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - mondayOffset);
    end.setTime(start.getTime());
    end.setDate(end.getDate() + 6);
  } else if (period === 'monthly') {
    start.setDate(1);
    end.setMonth(end.getMonth() + 1, 0);
  } else {
    start.setMonth(0, 1);
    end.setMonth(11, 31);
  }

  start.setHours(0, 0, 0, 0);
  end.setHours(23, 59, 59, 999);
  return { start, end };
};

const reportDateLabel = (value?: string | null): string => {
  if (!value) return 'Not recorded';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not recorded' : date.toLocaleDateString('en-ZA');
};

interface Club {
  id: string;
  name: string;
  contribution_id?: string;
  amount_due: number;
  status: string | null;
  group_type: string;
  contribution_mode: string;
}

interface Proof {
  id: string;
  contribution_id: string;
  groupName: string;
  month: string;
  amount: number;
  paymentState?: string;
  historicalOnly?: boolean;
  confirmedAmount?: number | null;
  recordedAmount?: number | null;
  remainingAmount?: number | null;
  status: string;
  uploadDate: string | null;
  hasImage: boolean;
  groupId: string;
  proofVersion: string | null;
  declineReason: string | null;
  canDelete: boolean;
  referenceNumber?: string;
}

export default function ProofOfPaymentsScreen() {
  const [photoExpanded, setPhotoExpanded] = React.useState(false);
  const { user, token } = useAuth();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ group_id?: string; month?: string; year?: string; contribution_id?: string; scope?: string; from?: string }>();
  const clubScoped = params.scope === 'club';
  const [expandedPaymentsMenu, setExpandedPaymentsMenu] = useState<'upload' | 'contributions' | 'proofs' | 'reports' | null>(null);
  const panelScroll = useRef<ScrollView>(null);
  const routeKey = JSON.stringify([params.scope, params.group_id, params.month, params.year, params.contribution_id, params.from]);
  const [appliedRoute, setAppliedRoute] = useState(routeKey);
  const routeReady = appliedRoute === routeKey;
  const invalidPeriod = !!(params.month || params.year) && !validPeriod(params.month, params.year);
  const [selectedContributionId, setSelectedContributionId] = useState(params.contribution_id || '');
  const [selectedGroup, setSelectedGroup] = useState(params.group_id || "");
  const [period, setPeriod] = useState(() => ({ month: Number(params.month) || new Date().getMonth() + 1, year: Number(params.year) || new Date().getFullYear() }));
  const [records, setRecords] = useState<any[]>([]);
  const API_URL = process.env.EXPO_PUBLIC_BACKEND_URL;

  const [showClubModal, setShowClubModal] = useState(false);
  const [clubsOwner, setClubsOwner] = useState<string | null>(null);
  const [clubs, setClubs] = useState<Club[]>([]);
  const [clubsError, setClubsError] = useState(false);
  const flexibleOwner = useRef<string | null>(null);
  const [selectedFlexibleClub, setSelectedFlexibleClub] = useState<Club | null>(null);
  const [flexibleAmount, setFlexibleAmount] = useState('');
  const [uploading, setUploading] = useState(false);
  const [loadingClubs, setLoadingClubs] = useState(false);
  const clubsErrorRef = useRef(clubsError);
  clubsErrorRef.current = clubsError;
  const [proofs, setProofs] = useState<Proof[]>([]);
  const [loadedProofContext, setLoadedProofContext] = useState<string | null>(null);
  const currentRecords = routeReady && loadedProofContext === `${user?.id}:${token}` ? records.filter(record => !clubScoped || record.group_id === params.group_id) : [];
  const selectedRecords = currentRecords.filter(record => (!selectedGroup || record.group_id === selectedGroup) && (!clubScoped || record.group_id === params.group_id) && !invalidPeriod && record.month === period.month && record.year === period.year);

  const [reportPeriod, setReportPeriod] = useState<MemberReportPeriod>('monthly');
  const [reportStatus, setReportStatus] = useState<MemberReportStatus>('all');
  const [reportGroup, setReportGroup] = useState('all');
  const [reportStartDate, setReportStartDate] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  });
  const [reportEndDate, setReportEndDate] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  });
  const [reportGenerating, setReportGenerating] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const reportRange = getMemberReportRange(reportPeriod, reportStartDate, reportEndDate);
  const reportClubOptions = Array.from(
    new Map(currentRecords.map(record => [record.group_id, {
      id: record.group_id,
      name: record.group_name,
    }])).values()
  );
  const reportSourceRecords = currentRecords.filter(record =>
    reportGroup === 'all' || record.group_id === reportGroup
  );
  const reportActivityRecords = reportSourceRecords.flatMap(record => {
    const state = record.payment_state;
    const status: MemberReportStatus | null =
      state === 'confirmed' ? 'confirmed'
      : state === 'awaiting_confirmation' ? 'awaiting_confirmation'
      : state === 'proof_declined' || record.proof_review_status === 'declined' ? 'proof_declined'
      : null;

    if (!status) return [];

    const activityDateValue = status === 'confirmed'
      ? record.confirmation_date
      : record.payment_date;
    const activityDate = activityDateValue ? new Date(activityDateValue) : null;

    return [{
      record,
      status,
      activityDate: activityDate && !Number.isNaN(activityDate.getTime()) ? activityDate : null,
    }];
  });
  const reportUndatedActivityCount = reportActivityRecords.filter(item =>
    !item.activityDate && (reportStatus === 'all' || item.status === reportStatus)
  ).length;
  const reportActivitiesInRange = reportActivityRecords.filter(item => {
    if (!item.activityDate || !reportRange) return false;
    return item.activityDate >= reportRange.start && item.activityDate <= reportRange.end;
  });
  const reportFilteredActivities = reportActivitiesInRange.filter(item =>
    reportStatus === 'all' || item.status === reportStatus
  );
  const reportClubSummaries = reportClubOptions
    .filter(club => reportGroup === 'all' || club.id === reportGroup)
    .map(club => {
      const activities = reportFilteredActivities.filter(item => item.record.group_id === club.id);
      const clubRecords = reportSourceRecords.filter(record => record.group_id === club.id);
      return {
        ...club,
        activities,
        confirmedTotal: reportActivitiesInRange
          .filter(item => item.record.group_id === club.id && item.status === 'confirmed')
          .reduce((sum, item) => sum + (Number(item.record.confirmed_amount) || 0), 0),
        outstandingTotal: clubRecords
          .filter(record => record.historical_only !== true)
          .reduce((sum, record) => sum + (Number(record.outstanding_amount) || 0), 0),
      };
    });
  const [proofSearch, setProofSearch] = useState('');
  const currentProofs = routeReady && loadedProofContext === `${user?.id}:${token}`
    ? proofs.filter(proof => !clubScoped || proof.groupId === params.group_id)
    : [];
  const [proofFilter, setProofFilter] = useState<'all' | 'confirmed' | 'proof_uploaded' | 'proof_declined' | 'other'>('all');
  const confirmedProofs = currentProofs.filter(p => ['confirmed', 'paid'].includes(p.status));
  const pendingProofs = currentProofs.filter(p => p.status === 'proof_uploaded');
  const declinedProofs = currentProofs.filter(p => p.status === 'proof_declined');
  const otherProofs = currentProofs.filter(p => !['confirmed', 'paid', 'proof_uploaded', 'proof_declined'].includes(p.status));
  const statusFilteredProofs = proofFilter === 'confirmed' ? confirmedProofs
    : proofFilter === 'proof_uploaded' ? pendingProofs
    : proofFilter === 'proof_declined' ? declinedProofs
    : proofFilter === 'other' ? otherProofs
    : currentProofs;
  const searchTerm = proofSearch.trim().toLowerCase();
  const visibleProofs = statusFilteredProofs.filter(proof => {
    if (!searchTerm) return true;
    const uploadDate = proof.uploadDate ? new Date(proof.uploadDate) : null;
    const dateValues = uploadDate && !Number.isNaN(uploadDate.getTime())
      ? [uploadDate.toLocaleDateString(), uploadDate.toISOString().slice(0, 10)]
      : [];
    const searchable = [
      proof.groupName,
      proof.referenceNumber,
      proof.month,
      proof.amount,
      paymentMoney(proof.amount),
      proof.contribution_id,
      ...dateValues,
    ].filter(value => value !== null && value !== undefined).join(' ').toLowerCase();
    return searchable.includes(searchTerm);
  });
  const accordionContext = `${user?.id}:${token}:${routeKey}:${period.year}:${period.month}`;
  const [expandedClubs, setExpandedClubs] = useState<{ owner: string; groups: Record<string, boolean> }>({ owner: accordionContext, groups: {} });
  const contributionGroups: { id: string; name: string; records: any[] }[] = Array.from((selectedRecords as any[]).reduce((groups, record) => {
    const group = groups.get(record.group_id) || { id: record.group_id, name: record.group_name, records: [] as any[] };
    group.records.push(record); groups.set(record.group_id, group); return groups;
  }, new Map<string, { id: string; name: string; records: any[] }>()).values());
  const groupExpanded = (id: string) => expandedClubs.owner === accordionContext && expandedClubs.groups[id] !== undefined
    ? expandedClubs.groups[id] : selectedGroup === id;
  const [detailClubs, setDetailClubs] = useState<{ owner: string; groups: Record<string, boolean> }>({ owner: accordionContext, groups: {} });
  const [proofsLoading, setProofsLoading] = useState(true);
  const [proofsError, setProofsError] = useState<string | null>(null);
  const [deletingProof, setDeletingProof] = useState<string | null>(null);
  const [viewingProof, setViewingProof] = useState<string | null>(null);
  const [viewerOwner, setViewerOwner] = useState<string | null>(null);
  const [proofImage, setProofImage] = useState<string | null>(null);
  const [proofMimeType, setProofMimeType] = useState<string>('image/jpeg');
  const [proofFileName, setProofFileName] = useState<string | null>(null);
  const [loadingProof, setLoadingProof] = useState(false);

  const proofRequest = useRef<{ key: string; sequence: number } | null>(null);
  const proofSequence = useRef(0);
  const requestContext = `${user?.id}:${token}`;
  const latestContext = useRef(requestContext);
  latestContext.current = requestContext;
  const actionContext = `${requestContext}:${clubScoped ? params.group_id : selectedGroup}:${period.year}:${period.month}:${selectedContributionId}`;
  const viewSequence = useRef(0);
  const clubDiscovery = useRef<{ context: string; ticket: number } | null>(null);
  const discoverySequence = useRef(0);
  const flexibleLookup = useRef<{ context: string; ticket: number } | null>(null);
  const uploadPending = useRef(false);
  const proofReadFailed = useRef(false);
  const recoveryContext = `${requestContext}:${clubScoped ? params.group_id : selectedGroup}`;
  const recovery = useRef<{ owner: string; contributionId: string; groupId: string; verified?: any } | null>(null);
  const recoveryOwner = useRef(recoveryContext);
  const operationTicket = useRef(0);
  const screenActive = useRef(true);
  const routeIdentity = useRef(routeKey);
  if (routeIdentity.current !== routeKey) {
    routeIdentity.current = routeKey;
    recovery.current = null;
    uploadPending.current = false;
    ++operationTicket.current;
    ++viewSequence.current;
  }
  const operationSelection = useRef(actionContext);
  if (operationSelection.current !== actionContext) {
    operationSelection.current = actionContext;
    uploadPending.current = false;
    ++operationTicket.current;
  }
  if (recoveryOwner.current !== recoveryContext) {
    recoveryOwner.current = recoveryContext;
    recovery.current = null;
    uploadPending.current = false;
    ++operationTicket.current;
  }
  const unverifiedCreation = { current: recovery.current && !recovery.current.verified };
  const latestAction = useRef(actionContext);
  latestAction.current = actionContext;
  React.useEffect(() => { ++viewSequence.current; setProofImage(null); setViewingProof(null); setSelectedFlexibleClub(club => flexibleOwner.current === recoveryOwner.current ? club : null); setDeletingProof(null); if (!uploadPending.current) setUploading(false); }, [actionContext]);
  React.useEffect(() => { setAppliedRoute(routeKey); setSelectedGroup(params.group_id || ""); setSelectedContributionId(params.contribution_id || ""); if (validPeriod(params.month, params.year)) setPeriod({ month: Number(params.month), year: Number(params.year) }); }, [params.group_id, params.month, params.year, params.contribution_id, routeKey]);
  React.useEffect(() => { setShowClubModal(false); setSelectedFlexibleClub(null); setProofImage(null); setViewingProof(null); setClubs([]); setSelectedContributionId(params.contribution_id || ""); setSelectedGroup(params.group_id || ""); if (validPeriod(params.month, params.year)) setPeriod({ month: Number(params.month), year: Number(params.year) }); }, [requestContext, params.contribution_id, params.group_id, params.month, params.year]);

  const fetchProofs = useCallback(async (force = false) => {
    if (!screenActive.current || latestContext.current !== `${user?.id}:${token}` || !user?.id || !token) return;
    const key = `${user?.id}:${token}`;
    if (!force && proofRequest.current?.key === key) return;
    const sequence = ++proofSequence.current;
    proofRequest.current = { key, sequence };
    setProofsLoading(true);
    setProofsError(null);
    try {
      const response = await axios.get(`${API_URL}/api/member/contributions/${user.id}`, {
        headers: { Authorization: `Bearer ${token}` }, timeout: 15000
      });
      if (!screenActive.current || sequence !== proofSequence.current || latestContext.current !== key) return;
      if (!Array.isArray(response.data.contributions) || response.data.contributions.some((record: any) => !record.contribution_id || !record.group_id) || new Set(response.data.contributions.map((record: any) => record.contribution_id)).size !== response.data.contributions.length) throw new Error("Invalid contribution response");
      const pendingRecovery = recovery.current;
      if (!uploadPending.current && pendingRecovery && pendingRecovery.owner === recoveryOwner.current && pendingRecovery.owner === `${key}:${pendingRecovery.groupId}` && !pendingRecovery.verified) {
        const matches = response.data.contributions.filter((row: any) => row.contribution_id === pendingRecovery.contributionId && row.group_id === pendingRecovery.groupId);
        const record = matches.length === 1 ? matches[0] : null;
        if (record && Number.isInteger(record.month) && Number.isInteger(record.year) && validPeriod(record.month, record.year) && (record.user_id == null || record.user_id === user.id) && !record.historical_only && record.proof_eligible) {
          recovery.current = { ...pendingRecovery, verified: record };
          operationSelection.current = `${key}:${record.group_id}:${record.year}:${record.month}:${record.contribution_id}`;
          setSelectedGroup(record.group_id);
          setSelectedContributionId(record.contribution_id);
          setPeriod({ month: record.month, year: record.year });
        }
      }
      proofReadFailed.current = false;
      setRecords(response.data.contributions);
      setLoadedProofContext(key);
      setProofs(response.data.contributions.filter((record: any) => record.proof_uploaded && !record.proof_dismissed).map((record: any) => ({
        id: record.contribution_id,
        contribution_id: record.contribution_id,
        groupId: record.group_id,
        groupName: record.group_name,
        month: new Date(record.year, record.month - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
        amount: record.amount_due,
        paymentState: record.payment_state,
        historicalOnly: record.historical_only,
        confirmedAmount: record.confirmed_amount,
        recordedAmount: record.amount_paid,
        remainingAmount: record.outstanding_amount,
        status: record.payment_state === 'confirmed' ? 'confirmed' : record.payment_state === 'awaiting_confirmation' ? 'proof_uploaded' : record.proof_review_status === 'declined' ? 'proof_declined' : record.contribution_status || record.status,
        uploadDate: record.payment_date,
        hasImage: !record.historical_only,
        proofVersion: record.proof_version,
        declineReason: record.proof_decline_reason,
        canDelete: record.proof_delete_eligible,
        referenceNumber: record.payment_reference || record.reference_number || ''
      })));
    } catch (error: any) {
      if (!screenActive.current || sequence !== proofSequence.current || latestContext.current !== key) return;
      proofReadFailed.current = true;
      setLoadedProofContext(null); setRecords([]); setProofs([]);
      setProofsError(error.response?.data?.detail || 'Unable to load proofs. Please try again.');
    } finally {
      if (proofRequest.current?.sequence === sequence) {
        proofRequest.current = null;
        setProofsLoading(false);
      }
    }
  }, [API_URL, user?.id, token]);

  useFocusEffect(useCallback(() => {
    screenActive.current = true;
    void fetchProofs();
    return () => {
      screenActive.current = false;
      ++operationTicket.current;
      ++viewSequence.current;
      uploadPending.current = false;
      setUploading(false);
      setViewingProof(null);
      setProofImage(null);
      setDeletingProof(null);
      if (!clubScoped) {
        setExpandedPaymentsMenu(null);
        panelScroll.current?.scrollTo({ y: 0, animated: false });
      }
    };
  }, [fetchProofs, clubScoped]));

  useFocusEffect(useCallback(() => {
    if (!clubScoped) return;
    const subscription = BackHandler?.addEventListener('hardwareBackPress', () => {
      router.replace({ pathname: '/club/[id]', params: { id: params.group_id || '', month: String(period.month), year: String(period.year), contribution_id: selectedContributionId, from: params.from || 'member' } });
      return true;
    });
    return () => subscription?.remove();
  }, [clubScoped, router, params.group_id, params.from, period.month, period.year, selectedContributionId]));

  const handleDeleteProof = (proof: Proof) => {
    const context = actionContext;
    if (!screenActive.current || latestAction.current !== context) return;
    const dialogTicket = operationTicket.current;
    Alert.alert('Delete Pending Proof', 'Remove this proof? Your contribution will remain unpaid.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => {
        if (!screenActive.current || latestAction.current !== context || operationTicket.current !== dialogTicket) return;
        if (deletingProof || uploadPending.current) return;
        const ticket = ++operationTicket.current;
        uploadPending.current = true;
        setDeletingProof(proof.contribution_id);
        try {
          await axios.delete(`${API_URL}/api/contributions/${proof.contribution_id}/proof`, {
            data: { proof_version: proof.proofVersion },
            headers: { Authorization: `Bearer ${token}` }
          });
          if (!screenActive.current || latestAction.current !== context || operationTicket.current !== ticket) return;
          ++viewSequence.current; setViewingProof(null); setProofImage(null);
          await fetchProofs(true);
        } catch (error: any) {
          if (!screenActive.current || latestAction.current !== context || operationTicket.current !== ticket) return;
          Alert.alert('Error', error.response?.data?.detail || 'Failed to delete pending proof');
        } finally {
          if (screenActive.current && latestAction.current === context && operationTicket.current === ticket) { uploadPending.current = false; setDeletingProof(null); }
        }
      } }
    ]);
  };

  const removeDeclinedProof = (proof: Proof) => {
    const context = actionContext;
    if (!screenActive.current || latestAction.current !== context) return;
    const dialogTicket = operationTicket.current;
    Alert.alert('Remove declined proof', 'Remove this declined proof from your view? Its review history is retained and you can still upload a replacement.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: async () => {
        if (!screenActive.current || latestAction.current !== context || operationTicket.current !== dialogTicket) return;
        if (deletingProof || uploadPending.current) return;
        const ticket = ++operationTicket.current;
        uploadPending.current = true;
        setDeletingProof(proof.contribution_id);
        try {
          await axios.post(`${API_URL}/api/contributions/${proof.contribution_id}/proof/dismiss`,
            { proof_version: proof.proofVersion }, {
              headers: { Authorization: `Bearer ${token}` }, timeout: 15000,
            });
          if (!screenActive.current || latestAction.current !== context || operationTicket.current !== ticket) return;
          ++viewSequence.current; setViewingProof(null); setProofImage(null);
          await fetchProofs(true);
        } catch {
          if (!screenActive.current || latestAction.current !== context || operationTicket.current !== ticket) return;
          Alert.alert('Unable to remove proof', 'Please refresh and try again. Your contribution has not been changed.');
        } finally { if (screenActive.current && latestAction.current === context && operationTicket.current === ticket) { uploadPending.current = false; setDeletingProof(null); } }
      } },
    ]);
  };

  const fetchClubs = useCallback(async () => {
    const context = requestContext;
    if (latestContext.current !== context) return;
    if (!screenActive.current || !user?.id || !token || clubDiscovery.current?.context === context) return;
    if (clubsOwner === context && !clubsErrorRef.current) return;
    const ticket = ++discoverySequence.current;
    clubDiscovery.current = { context, ticket };
    setClubsOwner(context);
    setClubs([]);
    setClubsError(false);
    setLoadingClubs(true);
    try {
      const response = await axios.get(`${API_URL}/api/member/dashboard/${user?.id}`, {
        headers: { Authorization: `Bearer ${token}` }, timeout: 15000,
      });
      if (!screenActive.current || latestContext.current !== context || discoverySequence.current !== ticket) return;
      if (!Array.isArray(response.data?.clubs)) throw new Error('Invalid club dashboard response');
      const availableClubs = response.data.clubs.map((club: any) => ({
        id: club.id,
        name: club.name,
        amount_due: club.monthly_contribution,
        status: club.status ?? null,
        group_type: club.group_type,
        contribution_mode: club.contribution_mode,
      }));
      setClubs(availableClubs);
      setClubsError(false);
    } catch (error) {
      if (!screenActive.current || latestContext.current !== context || discoverySequence.current !== ticket) return;
      console.error('Error fetching clubs:', error);
      setClubs([]);
      setClubsError(true);
    } finally {
      if (clubDiscovery.current?.ticket === ticket) clubDiscovery.current = null;
      if (screenActive.current && latestContext.current === context && discoverySequence.current === ticket) setLoadingClubs(false);
    }
  }, [API_URL, requestContext, user?.id, token, clubsOwner]);

  useFocusEffect(useCallback(() => {
    if (!clubScoped) void fetchClubs();
  }, [clubScoped, fetchClubs]));

  useFocusEffect(useCallback(() => {
    void fetchClubs();
  }, [requestContext]));

  const handleUploadPress = async () => {
    if (proofReadFailed.current || proofsError || latestAction.current !== actionContext || !screenActive.current || !routeReady || uploadPending.current) return;
    if (unverifiedCreation.current) { Alert.alert('Refresh Contributions', 'An earlier creation attempt needs checking. Refresh and identify the existing record before retrying proof upload. Do not blindly create another contribution.'); return; }
    const explicit = selectedContributionId ? selectedRecords.filter(record => record.contribution_id === selectedContributionId) : [];
    if (selectedContributionId && explicit.length !== 1) { Alert.alert('Contribution unavailable', 'Refresh and select the exact contribution.'); return; }
    if (explicit[0] && (!explicit[0].proof_eligible || explicit[0].historical_only)) { Alert.alert('Proof upload unavailable', 'The selected contribution is read-only or is not eligible for proof upload. Select an eligible contribution; no other record has been substituted.'); return; }
    const eligible = selectedRecords.filter(record => record.proof_eligible && !record.historical_only);
    const target = explicit[0] || (eligible.length === 1 ? eligible[0] : null);
    if (target) { await uploadProofForClub({ id: target.group_id, name: target.group_name, amount_due: target.amount_due }, target.contribution_id); return; }
    if (clubScoped) { Alert.alert('Select contribution', 'Select an eligible recorded contribution below. Use Record current-period contribution to create a new flexible contribution.'); return; }
    setShowClubModal(true);
    await fetchClubs();
  };

  const uploadProofForClub = async (
    club: Pick<Club, 'id' | 'name' | 'amount_due'>,
    contributionId?: string
  ) => {
    const uploadContext = actionContext;
    if (proofReadFailed.current || !screenActive.current || latestAction.current !== uploadContext) return;
    const actor = user?.id;
    const sessionToken = token;
    const matches = currentRecords.filter(record => record.contribution_id === contributionId && record.group_id === club.id);
    if (matches.length !== 1) { Alert.alert('Contribution unavailable', 'Refresh and select one exact contribution.'); return; }
    const target = matches[0];
    if (!screenActive.current || deletingProof || uploadPending.current || !target || !target.proof_eligible || target.historical_only || !actor || !sessionToken) return;
    const uploadTicket = ++operationTicket.current;
    uploadPending.current = true;
    try {
    setShowClubModal(false);

    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'image/*'],
      copyToCacheDirectory: true,
      multiple: false,
    });

    if (!screenActive.current || latestAction.current !== uploadContext || operationTicket.current !== uploadTicket) return;
    if (!result.canceled && result.assets[0]) {
      const asset = result.assets[0];

      if (asset.size && asset.size > 5 * 1024 * 1024) {
        Alert.alert('File Too Large', 'Please select a proof of payment smaller than 5 MB.');
        return;
      }

      const mimeType =
        asset.mimeType ||
        (asset.name?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');

      const base64 = await FileSystem.readAsStringAsync(asset.uri, {
        encoding: FileSystem.EncodingType.Base64,
      });

      const proofData = `data:${mimeType};base64,${base64}`;

      if (!screenActive.current || latestAction.current !== uploadContext || operationTicket.current !== uploadTicket) return;
      setUploading(true);
      try {
        if (!screenActive.current || latestAction.current !== uploadContext || operationTicket.current !== uploadTicket) return;
        const resolvedContributionId = target.contribution_id;

        await axios.post(`${API_URL}/api/contributions/upload-proof`, {
          contribution_id: resolvedContributionId,
          proof_image: proofData,
          proof_mime_type: mimeType,
          proof_file_name: asset.name || null,
          reference_number: target.payment_reference || '',
          user_id: actor,
        }, { headers: { Authorization: `Bearer ${sessionToken}` } });

        if (!screenActive.current || latestAction.current !== uploadContext || operationTicket.current !== uploadTicket) return;
        ++viewSequence.current;
        setViewingProof(null);
        setProofImage(null);
        Alert.alert(
          'Success!',
          `Proof of payment for ${club.name} has been uploaded. Awaiting admin confirmation.`,
          [{ text: 'OK' }]
        );

        await fetchProofs(true);
      } catch (error: any) {
        if (!screenActive.current || latestAction.current !== uploadContext || operationTicket.current !== uploadTicket) return;
        console.error('Upload error:', error);
        Alert.alert(
          'Upload Failed',
          error.response?.data?.detail || 'Failed to upload proof of payment. Please try again.'
        );
      } finally {
        if (screenActive.current && latestAction.current === uploadContext && operationTicket.current === uploadTicket) setUploading(false);
      }
    }
    } catch {
      if (screenActive.current && latestAction.current === uploadContext && operationTicket.current === uploadTicket) Alert.alert('Upload Failed', 'Could not read the selected proof. Your contribution remains unchanged; retry proof upload only.');
    } finally { if (operationTicket.current === uploadTicket) uploadPending.current = false; }
  };

  const handleSelectClub = async (club: Club) => {
    const isFlexible =
      club.contribution_mode === 'flexible_goal' ||
      club.group_type === 'travel';

    setSelectedGroup(club.id);
    setSelectedContributionId('');
    if (isFlexible) {
      flexibleOwner.current = `${requestContext}:${club.id}`;
      setShowClubModal(false);
      setSelectedFlexibleClub(club);
      setFlexibleAmount('');
      return;
    }

    setSelectedGroup(club.id);
    setShowClubModal(false);
    Alert.alert("Select contribution", "Choose the recorded contribution below before uploading proof.");
  };

  const handleFlexibleContribution = async () => {
    if (!screenActive.current || latestAction.current !== actionContext || recoveryOwner.current !== recoveryContext || uploadPending.current || unverifiedCreation.current || !selectedFlexibleClub || !user?.id || !token) return;
    const club = selectedFlexibleClub;
    const actor = user.id;
    const sessionToken = token;
    const owner = recoveryContext;
    const ticket = ++operationTicket.current;
    const current = () => screenActive.current && recoveryOwner.current === owner && operationTicket.current === ticket;
    uploadPending.current = true;
    let phase: 'creation' | 'verification' | 'upload' = 'creation';
    try {
      const amount = Number(flexibleAmount.replace(',', '.'));
      if (!Number.isFinite(amount) || amount <= 0) {
        Alert.alert('Invalid Amount', 'Please enter the amount you paid.');
        return;
      }
      const result = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/*'], copyToCacheDirectory: true, multiple: false });
      if (!current() || result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      if (asset.size && asset.size > 5 * 1024 * 1024) {
        Alert.alert('File Too Large', 'Please select a proof of payment smaller than 5 MB.');
        return;
      }
      const mimeType = asset.mimeType || (asset.name?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
      const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
      if (!current()) return;
      setUploading(true);
      recovery.current = { owner, contributionId: '', groupId: club.id };
      const response = await axios.post(`${API_URL}/api/member/contributions/flexible`, { group_id: club.id, amount }, { headers: { Authorization: `Bearer ${sessionToken}` } });
      if (!current()) return;
      const createdId = response.data?.contribution_id;
      const createdGroup = response.data?.group_id;
      recovery.current = { owner, contributionId: createdId, groupId: createdGroup };
      phase = 'verification';
      if (typeof createdId !== 'string' || !createdId || createdGroup !== club.id) throw new Error('Invalid creation response');
      const lookup = await axios.get(`${API_URL}/api/member/contributions/${actor}`, { headers: { Authorization: `Bearer ${sessionToken}` }, timeout: 15000 });
      if (!current()) return;
      const matches = Array.isArray(lookup.data?.contributions) ? lookup.data.contributions.filter((row: any) => row.contribution_id === createdId && row.group_id === createdGroup) : [];
      if (matches.length !== 1 || !Number.isInteger(matches[0].month) || !Number.isInteger(matches[0].year) || !validPeriod(matches[0].month, matches[0].year) || (matches[0].user_id != null && matches[0].user_id !== actor) || matches[0].historical_only || !matches[0].proof_eligible) throw new Error('Created record unavailable');
      const verified = matches[0];
      recovery.current = { owner, contributionId: createdId, groupId: createdGroup, verified };
      setRecords(lookup.data.contributions);
      setLoadedProofContext(`${actor}:${sessionToken}`);
      operationSelection.current = `${actor}:${sessionToken}:${verified.group_id}:${verified.year}:${verified.month}:${verified.contribution_id}`;
      setSelectedGroup(verified.group_id);
      setSelectedContributionId(verified.contribution_id);
      setPeriod({ month: verified.month, year: verified.year });
      setSelectedFlexibleClub(null);
      setFlexibleAmount('');
      phase = 'upload';
      await axios.post(`${API_URL}/api/contributions/upload-proof`, { contribution_id: verified.contribution_id, proof_image: `data:${mimeType};base64,${base64}`, proof_mime_type: mimeType, proof_file_name: asset.name || null, reference_number: verified.payment_reference || '', user_id: actor }, { headers: { Authorization: `Bearer ${sessionToken}` } });
      if (!current()) return;
      recovery.current = null;
      Alert.alert('Success!', `Proof of payment for ${club.name} has been uploaded. Awaiting admin confirmation.`, [{ text: 'OK' }]);
      await fetchProofs(true);
    } catch (error: any) {
      if (!current()) return;
      if (phase === 'creation' && error.response?.status >= 400 && error.response.status < 500) recovery.current = null;
      setSelectedFlexibleClub(null);
      if (phase === 'creation') Alert.alert('Contribution creation failed', 'Creation could not be confirmed. Refresh Contributions and check for an existing record before trying again. Do not blindly create another contribution.');
      else if (phase === 'verification') Alert.alert('Contribution recorded', 'Creation succeeded, but continuation could not be verified. Return to Contributions and refresh to identify the existing record. No proof was uploaded. Do not create it again.');
      else Alert.alert('Proof upload failed', 'Your contribution already exists and was verified. Its contribution and period remain selected. Retry proof upload only; do not create another contribution.');
    } finally {
      if (current()) { uploadPending.current = false; setUploading(false); }
    }
  };

  const handleViewProof = async (proof: Proof) => {
    if (!proof.contribution_id) {
      Alert.alert('Error', 'Cannot view proof - contribution ID not found');
      return;
    }

    const viewContext = actionContext;
    if (!screenActive.current || latestAction.current !== viewContext) return;
    const viewTicket = ++viewSequence.current;
    setViewerOwner(viewContext);
    setLoadingProof(true);
    setViewingProof(proof.id);

    try {
      const response = await axios.get(
        `${API_URL}/api/contributions/${proof.contribution_id}/proof?user_id=${user?.id}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!screenActive.current || latestAction.current !== viewContext || viewSequence.current !== viewTicket) return;
      const proofData = response.data.proof_image;
      const mimeType =
        response.data.proof_mime_type ||
        (proofData?.startsWith('data:application/pdf') ? 'application/pdf' : 'image/jpeg');

      setProofMimeType(mimeType);
      setProofFileName(response.data.proof_file_name || null);

      if (mimeType === 'application/pdf') {
        const isAvailable = await Sharing.isAvailableAsync();
        if (!screenActive.current || latestAction.current !== viewContext || viewSequence.current !== viewTicket) return;
        if (!isAvailable) {
          Alert.alert('Error', 'Opening PDF files is not available on this device.');
          setViewingProof(null);
          return;
        }

        const base64Data = proofData.replace(/^data:application\/pdf;base64,/, '');
        const fileUri = FileSystem.documentDirectory + `proof_${Date.now()}.pdf`;

        await FileSystem.writeAsStringAsync(fileUri, base64Data, {
          encoding: FileSystem.EncodingType.Base64,
        });

        if (!screenActive.current || latestAction.current !== viewContext || viewSequence.current !== viewTicket) return;
        setViewingProof(null);
        await Sharing.shareAsync(fileUri, {
          mimeType: 'application/pdf',
          dialogTitle: 'Open Proof of Payment',
        });
        return;
      }

      setProofImage(proofData);
    } catch (error: any) {
      if (!screenActive.current || latestAction.current !== viewContext || viewSequence.current !== viewTicket) return;
      Alert.alert('Error', error.response?.data?.detail || 'Failed to load proof of payment');
      setViewingProof(null);
    } finally {
      if (screenActive.current && latestAction.current === viewContext && viewSequence.current === viewTicket) setLoadingProof(false);
    }
  };

  const handleDownloadProof = async () => {
    if (!proofImage) return;

    const downloadContext = latestAction.current;
    const downloadTicket = viewSequence.current;
    try {
      const isAvailable = await Sharing.isAvailableAsync();
      if (latestAction.current !== downloadContext || viewSequence.current !== downloadTicket) return;
      if (!isAvailable) {
        Alert.alert('Error', 'Sharing is not available on this device');
        return;
      }

      const isPdf =
        proofMimeType === 'application/pdf' ||
        proofImage.startsWith('data:application/pdf');

      const extension = isPdf ? 'pdf' : 'jpg';
      const filename = proofFileName || `proof_${Date.now()}.${extension}`;
      const fileUri = FileSystem.documentDirectory + filename;

      const base64Data = proofImage.replace(/^data:[^;]+;base64,/, '');

      await FileSystem.writeAsStringAsync(fileUri, base64Data, {
        encoding: FileSystem.EncodingType.Base64,
      });

      if (latestAction.current !== downloadContext || viewSequence.current !== downloadTicket) return;
      await Sharing.shareAsync(fileUri, {
        mimeType: isPdf ? 'application/pdf' : proofMimeType,
        dialogTitle: 'Save Proof of Payment',
      });
    } catch (error) {
      if (latestAction.current !== downloadContext || viewSequence.current !== downloadTicket) return;
      console.error('Download error:', error);
      Alert.alert('Error', 'Failed to save proof of payment');
    }
  };

  const handleGenerateMemberStatement = async () => {
    if (reportGenerating) return;
    if (!reportRange) {
      setReportError('Please enter a valid custom date range.');
      return;
    }

    const periodLabel = reportPeriod === 'custom'
      ? `${reportStartDate} to ${reportEndDate}`
      : reportPeriod === 'weekly' ? 'Current week (Monday to Sunday)'
      : reportPeriod === 'monthly' ? 'Current calendar month'
      : 'Current calendar year';

    const selectedClubName = reportGroup === 'all'
      ? (clubScoped ? 'This club' : 'All clubs')
      : reportClubOptions.find(club => club.id === reportGroup)?.name || 'Selected club';

    const statusLabel = reportStatus === 'all' ? 'All activity statuses'
      : reportStatus === 'confirmed' ? 'Confirmed payments'
      : reportStatus === 'awaiting_confirmation' ? 'Awaiting confirmation'
      : 'Declined proofs';

    const clubs: MemberStatementClub[] = reportClubSummaries.map(club => ({
      id: club.id,
      name: club.name,
      confirmedTotal: club.confirmedTotal,
      outstandingTotal: club.outstandingTotal,
      activities: club.activities.map(({ record, status, activityDate }) => ({
        contributionPeriod: new Date(Number(record.year), Number(record.month) - 1, 1)
          .toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' }),
        status: status === 'confirmed' ? 'Confirmed'
          : status === 'awaiting_confirmation' ? 'Awaiting confirmation' : 'Declined proof',
        expectedAmount: Number(record.expected_amount ?? record.amount_due) || 0,
        confirmedAmount: Number(record.confirmed_amount) || 0,
        outstandingAmount: Number(record.outstanding_amount) || 0,
        membershipReference: record.payment_reference || null,
        referenceNumber: record.reference_number && record.reference_number !== record.payment_reference ? record.reference_number : null,
        activityDate: activityDate ? activityDate.toISOString() : null,
        submittedDate: record.payment_date || null,
        confirmationDate: record.confirmation_date || null,
      })),
    }));

    if (!clubs.length) {
      setReportError('There are no club contribution records available for this report.');
      return;
    }

    setReportGenerating(true);
    setReportError(reportUndatedActivityCount
      ? `${reportUndatedActivityCount} activity record(s) have no valid activity date and will be excluded.`
      : null);

    try {
      const data: MemberStatementData = {
        memberName: user?.full_name?.trim() || 'Clubvel member',
        generatedDate: new Date().toLocaleDateString('en-ZA'),
        periodLabel,
        filtersLabel: `${selectedClubName} • ${statusLabel}`,
        clubs,
      };
      const generated = await generateMemberStatementPDF(data);
      if (!generated.success || !generated.uri) {
        Alert.alert('Unable to generate statement', generated.message);
        return;
      }
      const shared = await sharePDFReport(generated.uri);
      if (!shared.success) Alert.alert('Statement generated', shared.message);
    } catch {
      Alert.alert('Unable to generate statement', 'Please try again. Your contribution records have not been changed.');
    } finally {
      setReportGenerating(false);
    }
  };

  return (
    <View style={styles.container}>
      <ProfilePhotoViewer visible={photoExpanded} photoUri={user?.profile_photo} displayName={user?.full_name} onClose={() => setPhotoExpanded(false)} />
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 16) }]}>
        <View style={styles.headerTitleRow} />
        <View style={styles.welcomeRow}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Expand profile photo"
            style={styles.profileButton}
            onPress={() => user?.profile_photo ? setPhotoExpanded(true) : router.push('/(member)/profile')}
          >
            <ProfilePhotoFrame size={148}>{user?.profile_photo ? (
              <Image source={{ uri: user.profile_photo }} style={styles.profileImage} resizeMode="cover" />
            ) : (
              <View style={styles.profilePlaceholder}>
                <Ionicons name="person" size={44} color={Colors.white} />
              </View>
            )}</ProfilePhotoFrame>
          </TouchableOpacity>
          <View style={styles.greetingBlock}>
            <Text style={styles.greeting}>Proof of Payments</Text>
          </View>
        </View>
        <View style={styles.headerDivider} />
        <View style={styles.headerDateRow}>
          <Text style={styles.headerDate}>{new Date().toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' })}</Text>
          <Text style={styles.headerClubsLabel}>YOUR PAYMENTS</Text>
        </View>
      </View>

          {clubScoped && <TouchableOpacity style={{ backgroundColor: Colors.primary, paddingHorizontal: 24, paddingBottom: 12 }} accessibilityLabel="Back to Club Home" onPress={() => router.replace({ pathname: '/club/[id]', params: { id: params.group_id || '', month: String(period.month), year: String(period.year), contribution_id: selectedContributionId, from: params.from || 'member' } })}><Text style={styles.headerSubtitle}>Back to Club Home</Text></TouchableOpacity>}
      <ScrollView ref={panelScroll} style={styles.content} refreshControl={<RefreshControl refreshing={proofsLoading} onRefresh={() => void fetchProofs()} />}>
        {invalidPeriod && <Text>Invalid contribution period. Return to Club Home and select a valid period.</Text>}
        {clubScoped && <TouchableOpacity accessibilityLabel="Record current-period contribution" onPress={async () => {
          const context = actionContext;
    if (!screenActive.current || latestAction.current !== context) return;
          const ticket = operationTicket.current;
          if (flexibleLookup.current?.context === context) return;
          if (!screenActive.current || !routeReady || invalidPeriod || uploadPending.current || unverifiedCreation.current) return;
          flexibleLookup.current = { context, ticket };
          try {
            const response = await axios.get(`${API_URL}/api/member/club/${params.group_id}/user/${user?.id}`, { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 });
            if (!screenActive.current || latestAction.current !== context) return;
            const group = response.data?.group;
            if (group?.id !== params.group_id || !(group.contribution_mode === 'flexible_goal' || group.type === 'travel')) { Alert.alert('Recorded contributions only', 'Select an existing contribution for this club.'); return; }
            flexibleOwner.current = `${requestContext}:${group.id}`;
            setSelectedFlexibleClub({ id: group.id, name: group.name, amount_due: 0, status: null, group_type: group.type, contribution_mode: group.contribution_mode });
            setFlexibleAmount('');
          } catch { if (screenActive.current && latestAction.current === context && operationTicket.current === ticket) Alert.alert('Unable to continue', 'Refresh your club and try again.'); } finally { if (flexibleLookup.current?.ticket === ticket) flexibleLookup.current = null; }
        }}><Text>Record current-period contribution</Text></TouchableOpacity>}
        <View style={{ backgroundColor: '#E4C447', paddingHorizontal: 20, paddingTop: 8, paddingBottom: 2 }}>
          <Text
            accessibilityRole="button"
            onPress={() => setExpandedPaymentsMenu(value => value === 'upload' ? null : 'upload')}
            style={{ color: '#26352D', fontSize: 15, fontWeight: '400', letterSpacing: 1.1 }}
          >PAYMENTS</Text>
          <View style={{ height: 104, alignItems: 'center', justifyContent: 'center' }}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={expandedPaymentsMenu === 'upload' ? 'Close payment actions' : 'Open payment actions'}
              accessibilityState={{ expanded: expandedPaymentsMenu === 'upload' }}
              onPress={() => setExpandedPaymentsMenu(value => value === 'upload' ? null : 'upload')}
              style={{ height: 100, width: 100, alignItems: 'center', justifyContent: 'center' }}
            >
              {expandedPaymentsMenu === 'upload' ? (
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
            <Text accessibilityRole="button" onPress={() => setExpandedPaymentsMenu(value => value === 'upload' ? null : 'upload')} style={{ color: '#26352D', fontSize: 14, fontWeight: '400', letterSpacing: 1 }}>
              {expandedPaymentsMenu === 'upload' ? 'SELECT AN OPTION' : 'TAP TO MANAGE'}
            </Text>
            <Text accessibilityRole="button" onPress={() => setExpandedPaymentsMenu(value => value === 'upload' ? null : 'upload')} style={{ color: '#26352D', fontSize: 14, fontWeight: '400', letterSpacing: 1 }}>
              {expandedPaymentsMenu === 'upload' ? 'CLOSE MENU' : '4 OPTIONS'}
            </Text>
          </View>
        </View>
        {expandedPaymentsMenu === 'upload' && (
          <Modal visible transparent animationType="fade" onRequestClose={() => setExpandedPaymentsMenu(null)}>
            <View style={[styles.destinationOverlay, { backgroundColor: 'rgba(30,35,42,0.94)', paddingHorizontal: 12 }]}>
              <View style={[styles.destinationCard, { width: '100%', height: 'auto', minHeight: 0, maxHeight: '88%' }]}>
                <View style={styles.destinationHeader}>
                  <Text style={styles.destinationTitle}>Payments</Text>
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close payment actions" onPress={() => setExpandedPaymentsMenu(null)} style={styles.destinationClose}>
                    <Ionicons name="close" size={22} color={Colors.white} />
                  </TouchableOpacity>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, padding: 16 }}>
            <TouchableOpacity
              accessibilityRole="button"
              disabled={uploading || invalidPeriod}
              onPress={() => {
                setExpandedPaymentsMenu(null);
                handleUploadPress();
              }}
              style={{ width: '48%', minHeight: 124, borderRadius: 16, backgroundColor: '#DD6542', alignItems: 'center', justifyContent: 'center', padding: 12, opacity: uploading || invalidPeriod ? 0.45 : 1 }}
            >
              <Ionicons name="cloud-upload-outline" size={27} color="#FFFFFF" />
              <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700', textAlign: 'center', marginTop: 9 }}>Upload Proof of Payment</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => {
                setExpandedPaymentsMenu('contributions');
                if (!clubScoped) void fetchClubs();
              }}
              style={{ width: '48%', minHeight: 124, borderRadius: 16, backgroundColor: '#66708A', alignItems: 'center', justifyContent: 'center', padding: 12 }}
            >
              <Ionicons name="wallet-outline" size={27} color="#FFFFFF" />
              <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700', textAlign: 'center', marginTop: 9 }}>My Contributions</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={() => setExpandedPaymentsMenu('proofs')}
              style={{ width: '48%', minHeight: 124, borderRadius: 16, backgroundColor: '#CA374B', alignItems: 'center', justifyContent: 'center', padding: 12 }}
            >
              <Ionicons name="document-text-outline" size={27} color="#FFFFFF" />
              <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700', textAlign: 'center', marginTop: 9 }}>My Proof of Payments</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="My Payment Reports"
              onPress={() => {
                setReportError(null);
                setReportGroup('all');
                setExpandedPaymentsMenu('reports');
              }}
              style={{ width: '48%', minHeight: 124, borderRadius: 16, backgroundColor: '#E4C245', alignItems: 'center', justifyContent: 'center', padding: 12 }}
            >
              <Ionicons name="bar-chart-outline" size={27} color="#FFFFFF" />
              <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700', textAlign: 'center', marginTop: 9 }}>My Payment Reports</Text>
            </TouchableOpacity>
                </View>
              </View>
            </View>
          </Modal>
        )}

        <BrandedBanner placement="member_payments" />
        <ClubvelSpotlight placement="member_payments" />


        {expandedPaymentsMenu === 'contributions' && <Modal visible transparent animationType="fade" onRequestClose={() => setExpandedPaymentsMenu(null)}>
          <View style={styles.destinationOverlay}>
            <View style={styles.destinationCard}>
              <View style={styles.destinationHeader}>
                <Text style={styles.destinationTitle}>My Contributions</Text>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close My Contributions" onPress={() => setExpandedPaymentsMenu(null)} style={styles.destinationClose}>
                  <Ionicons name="close" size={22} color={Colors.white} />
                </TouchableOpacity>
              </View>
              <ScrollView style={styles.destinationScroll} contentContainerStyle={styles.destinationScrollContent} nestedScrollEnabled showsVerticalScrollIndicator>
                <View style={styles.section}>
          <View>
          {!clubScoped && <View style={{ marginBottom: 14 }}>
            <Text style={{ fontWeight: '700', marginBottom: 8, color: Colors.primary }}>My Clubs</Text>
            {loadingClubs && clubs.length === 0 ? (
              <ActivityIndicator color={Colors.clementine} />
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {Array.from(new Map([
                  ...clubs.map(club => [club.id, { id: club.id, name: club.name }] as const),
                  ...currentRecords.map(record => [record.group_id, { id: record.group_id, name: record.group_name }] as const),
                ]).values()).map(club => (
                  <TouchableOpacity key={club.id} accessibilityRole="button" accessibilityLabel={`Select contribution club ${club.name}`} onPress={() => { setSelectedGroup(club.id); setSelectedContributionId(""); }} style={{ backgroundColor: 'transparent', borderColor: Colors.clementine, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, marginRight: 8 }}>
                    <Text style={{ color: Colors.primary, fontWeight: selectedGroup === club.id ? '700' : '500' }}>{club.name}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}
          </View>}
          <Text style={{ fontWeight: '700', color: Colors.primary, marginBottom: 6 }}>Select Month</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
            {Array.from({ length: 12 }, (_, i) => i + 1).map(month => (
              <TouchableOpacity key={month} accessibilityRole="button" accessibilityLabel={`Select month ${month}`} onPress={() => { setSelectedContributionId(''); setPeriod(previous => ({ ...previous, month })); }} style={{ backgroundColor: 'transparent', borderColor: Colors.clementine, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, marginRight: 6 }}>
                <Text style={{ color: Colors.primary, fontWeight: period.month === month ? '700' : '500' }}>{new Date(2000, month - 1, 1).toLocaleDateString('en-US', { month: 'short' })}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
          <Text style={{ fontWeight: '700', color: Colors.primary, marginBottom: 6 }}>Select Year</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
            {Array.from({ length: 11 }, (_, i) => 2026 + i).map(year => (
              <TouchableOpacity key={year} accessibilityRole="button" accessibilityLabel={`Select year ${year}`} onPress={() => { setSelectedContributionId(''); setPeriod(previous => ({ ...previous, year })); }} style={{ backgroundColor: 'transparent', borderColor: Colors.clementine, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, marginRight: 6 }}>
                <Text style={{ color: Colors.primary, fontWeight: period.year === year ? '700' : '500' }}>{year}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
          {!proofsLoading && !proofsError && selectedRecords.length === 0 && (
            <View style={styles.contributionEmptyState}>
              <Ionicons name="wallet-outline" size={48} color={Colors.textMuted} />
              <Text style={styles.emptyStateText}>No contribution recorded for this period.</Text>
            </View>
          )}
          {contributionGroups.map(group => <View key={group.id} style={styles.clubSection}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Toggle contributions ${group.name}`} accessibilityState={{ expanded: groupExpanded(group.id) }} style={styles.clubRibbon} onPress={() => {
              if (latestAction.current !== actionContext || !routeReady) return;
              if (groupExpanded(group.id)) setDetailClubs(previous => ({ owner: accordionContext, groups: { ...(previous.owner === accordionContext ? previous.groups : {}), [group.id]: false } }));
              setExpandedClubs(previous => ({ owner: accordionContext, groups: { ...(previous.owner === accordionContext ? previous.groups : {}), [group.id]: !groupExpanded(group.id) } }));
            }}>
              <Text style={styles.clubRibbonTitle}>{group.name}</Text>
              <Ionicons name={groupExpanded(group.id) ? 'chevron-up' : 'chevron-down'} size={18} color={Colors.primary} />
            </TouchableOpacity>
            {groupExpanded(group.id) && <View>
              <View style={styles.clubOverview}>
                <Text>{group.records.length} {group.records.length === 1 ? 'contribution' : 'contributions'}</Text>
                {(() => {
                  const counts = contributionStatusCounts(group.records);
                  return counts ? <View style={styles.contributionCounts} accessibilityLabel={`Contribution status counts ${group.name}`}>
                    <Text>Paid: {counts.paid}</Text><Text>Awaiting: {counts.awaiting}</Text><Text>Declined: {counts.declined}</Text>
                    {counts.other > 0 && <Text>Other / unavailable: {counts.other}</Text>}
                  </View> : <Text>Contribution counts unavailable. View details to check the records.</Text>;
                })()}
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={`View contribution details ${group.name}`} accessibilityState={{ expanded: detailClubs.owner === accordionContext && !!detailClubs.groups[group.id] }} style={styles.contributionDetailsAction} onPress={() => {
                  if (latestAction.current !== actionContext || !routeReady || !screenActive.current) return;
                  setDetailClubs(previous => ({ owner: accordionContext, groups: { ...(previous.owner === accordionContext ? previous.groups : {}), [group.id]: !(previous.owner === accordionContext && previous.groups[group.id]) } }));
                }}><Text style={styles.contributionDetailsLabel}>{detailClubs.owner === accordionContext && detailClubs.groups[group.id] ? 'Hide details' : 'View details'}</Text></TouchableOpacity>
              </View>
              {detailClubs.owner === accordionContext && detailClubs.groups[group.id] && <View>
              {group.records.map(record => <View key={record.contribution_id} style={styles.proofCard}>
            <TouchableOpacity accessibilityLabel={`Select contribution ${record.contribution_id}`} onPress={() => setSelectedContributionId(record.contribution_id)}><Text style={styles.proofGroupName}>Contribution {record.month}/{record.year}{selectedContributionId === record.contribution_id ? " ✓" : ""}</Text></TouchableOpacity>
            <Text>{record.month}/{record.year} · {paymentStateLabel(record.payment_state)}</Text>
            <Text>Expected: {paymentMoney(record.expected_amount)}</Text>
            <Text>Confirmed Collected: {paymentMoney(record.confirmed_amount)}</Text>
            <Text>Recorded, unconfirmed: {paymentMoney(record.recorded_unconfirmed_amount)}</Text>
            <Text>Outstanding: {paymentMoney(record.outstanding_amount)}</Text>
            {record.historical_only ? <Text>Historical contribution — read only</Text> : <TouchableOpacity accessibilityLabel={`Open contribution ${record.contribution_id}`} onPress={() => router.push({ pathname: '/(member)/club/[id]', params: { id: record.group_id, month: String(record.month), year: String(record.year), contribution_id: record.contribution_id, scope: params.scope, from: params.from } })}><Text>Contribution details and history</Text></TouchableOpacity>}
            {!record.historical_only && record.proof_eligible && <TouchableOpacity accessibilityLabel={`Upload proof for contribution ${record.contribution_id}`} disabled={uploading} onPress={() => uploadProofForClub({ id: record.group_id, name: record.group_name, amount_due: record.amount_due }, record.contribution_id)}><Text>{record.proof_review_status === 'declined' ? 'Replace Proof' : 'Upload Proof'}</Text></TouchableOpacity>}
          </View>)}
              </View>}
            </View>}
          </View>)}
                </View>
                </View>
              </ScrollView>
            </View>
          </View>
        </Modal>}

        {expandedPaymentsMenu === 'proofs' && <Modal visible transparent animationType="fade" onRequestClose={() => setExpandedPaymentsMenu(null)}>
          <View style={styles.destinationOverlay}>
            <View style={styles.destinationCard}>
              <View style={styles.destinationHeader}>
                <Text style={styles.destinationTitle}>My Proof of Payments</Text>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close My Proof of Payments" onPress={() => setExpandedPaymentsMenu(null)} style={styles.destinationClose}>
                  <Ionicons name="close" size={22} color={Colors.white} />
                </TouchableOpacity>
              </View>
              <ScrollView style={styles.destinationScroll} contentContainerStyle={styles.destinationScrollContent} nestedScrollEnabled showsVerticalScrollIndicator>
                <View style={styles.section}>
          <View>
        {/* Summary Card */}
        {loadedProofContext === requestContext && !proofsError && <>
        <TextInput
          accessibilityLabel="Search proof of payments"
          placeholder="Search club, reference, amount, date or period"
          placeholderTextColor={Colors.textMuted}
          value={proofSearch}
          onChangeText={setProofSearch}
          style={styles.proofSearchInput}
          returnKeyType="search"
          autoCapitalize="none"
          clearButtonMode="while-editing"
        />
        <View style={styles.summaryCard}>
          <View style={styles.summaryRow}>
            <TouchableOpacity style={styles.summaryItem} accessibilityRole="button" accessibilityLabel="Show total proofs" accessibilityState={{ selected: proofFilter === 'all' }} activeOpacity={0.75} onPress={() => setProofFilter('all')}>
              <Text style={styles.summaryLabel}>Total Proofs</Text>
              <Text style={styles.summaryValue}>{currentProofs.length}</Text>
            <Ionicons name="chevron-down" size={14} color={Colors.white} />
            </TouchableOpacity>
            <View style={styles.summaryDivider} />
            <TouchableOpacity style={styles.summaryItem} accessibilityRole="button" accessibilityLabel="Show confirmed" accessibilityState={{ selected: proofFilter === 'confirmed' }} activeOpacity={0.75} onPress={() => setProofFilter('confirmed')}>
              <Text style={styles.summaryLabel}>Confirmed</Text>
              <Text style={[styles.summaryValue, styles.confirmedValue]}>
                {confirmedProofs.length}
              </Text>
            <Ionicons name="chevron-down" size={14} color={Colors.white} />
            </TouchableOpacity>
            <View style={styles.summaryDivider} />
            <TouchableOpacity style={styles.summaryItem} accessibilityRole="button" accessibilityLabel="Show pending" accessibilityState={{ selected: proofFilter === 'proof_uploaded' }} activeOpacity={0.75} onPress={() => setProofFilter('proof_uploaded')}>
              <Text style={styles.summaryLabel}>Pending</Text>
              <Text style={[styles.summaryValue, styles.pendingValue]}>
                {pendingProofs.length}
              </Text>
            <Ionicons name="chevron-down" size={14} color={Colors.white} />
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.proofCategories}>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Show declined proofs" accessibilityState={{ selected: proofFilter === 'proof_declined' }} onPress={() => setProofFilter('proof_declined')}><Text>Declined: {declinedProofs.length}</Text></TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Show other proofs" accessibilityState={{ selected: proofFilter === 'other' }} onPress={() => setProofFilter('other')}><Text>Other: {otherProofs.length}</Text></TouchableOpacity>
        </View>

        </>}
        {/* Proofs List */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Proofs of Payment</Text>
          {proofFilter !== 'all' && <View>
            <Text accessibilityLiveRegion="polite">Showing {proofFilter === 'confirmed' ? 'confirmed' : proofFilter === 'proof_uploaded' ? 'pending review' : proofFilter === 'proof_declined' ? 'declined' : 'other status'} proofs ({visibleProofs.length})</Text>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Show all proofs" onPress={() => { setProofFilter('all'); setProofSearch(''); }}><Text style={styles.viewProofText}>Show all</Text></TouchableOpacity>
          </View>}

          {proofsError ? (
            <View style={styles.emptyState}>
              <Text style={styles.emptyStateText}>{proofsError}</Text>
              <TouchableOpacity style={styles.viewProofButton} onPress={() => void fetchProofs()}>
                <Text style={styles.viewProofText}>Retry</Text>
              </TouchableOpacity>
            </View>
          ) : proofsLoading && currentProofs.length === 0 ? (
            <ActivityIndicator color={Colors.mediumGreen} />
          ) : visibleProofs.length === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="document-text-outline" size={48} color={Colors.textMuted} />
              <Text style={styles.emptyStateText}>{proofSearch.trim() ? 'No proofs match your search' : proofFilter === 'all' ? 'No proofs uploaded yet' : 'No proofs match this filter'}</Text>
              {proofFilter === 'all' && !proofSearch.trim() && <Text style={styles.emptyStateSubtext}>Tap the button above to upload your first proof</Text>}
            </View>
          ) : (
            visibleProofs.map((proof) => (
              <View key={proof.id} style={styles.proofCard}>
                <View style={styles.proofHeader}>
                  <Ionicons name="document-text" size={24} color={Colors.mediumGreen} />
                  <View style={styles.proofInfo}>
                    <Text style={styles.proofGroupName}>{proof.groupName}</Text>
                    <Text style={styles.proofMonth}>{proof.month}</Text>
                  </View>
                  <StatusPill status={proof.status} label={paymentStateLabel(proof.paymentState)} />
                </View>

                <View style={styles.proofDetails}>
                  <View style={styles.proofDetailRow}>
                    <Text style={styles.proofDetailLabel}>Amount:</Text>
                    <Text style={styles.proofDetailValue}>{paymentMoney(proof.amount)}</Text>
                  </View>
                  <View style={styles.proofDetailRow}>
                    <Text style={styles.proofDetailLabel}>Uploaded:</Text>
                    <Text style={styles.proofDetailValue}>{proof.uploadDate ? new Date(proof.uploadDate).toLocaleDateString() : 'Not recorded'}</Text>
                  </View>
                  {!!proof.referenceNumber && <View style={styles.proofDetailRow}>
                    <Text style={styles.proofDetailLabel}>Payment reference:</Text>
                    <Text style={styles.proofDetailValue}>{proof.referenceNumber}</Text>
                  </View>}
                </View>



                {proof.status === 'proof_declined' && proof.declineReason && (
                  <Text style={styles.proofDetailLabel}>Decline reason: {proof.declineReason}</Text>
                )}
                {proof.hasImage && (
                  <View style={styles.proofActions}>
                    <TouchableOpacity
                      style={styles.viewProofButton}
                      onPress={() => handleViewProof(proof)}
                    >
                      <Ionicons name="eye" size={18} color={Colors.mediumGreen} />
                      <Text style={styles.viewProofText}>View Proof</Text>
                    </TouchableOpacity>
                  </View>
                )}
                {proof.canDelete && proof.status === 'proof_uploaded' && (
                  <TouchableOpacity style={styles.viewProofButton} disabled={!!deletingProof || uploading}
                    onPress={() => handleDeleteProof(proof)}>
                    <Text style={styles.viewProofText}>Delete Pending Proof</Text>
                  </TouchableOpacity>
                )}
                {!proof.historicalOnly && proof.status === 'proof_declined' && (
                  <TouchableOpacity style={styles.viewProofButton} disabled={uploading || !!deletingProof}
                    onPress={() => uploadProofForClub({ id: proof.groupId, name: proof.groupName, amount_due: proof.amount }, proof.contribution_id)}>
                    <Text style={styles.viewProofText}>Replace Proof</Text>
                  </TouchableOpacity>
                )}
                {!proof.historicalOnly && proof.status === 'proof_declined' && (
                  <TouchableOpacity style={styles.viewProofButton} disabled={uploading || !!deletingProof}
                    onPress={() => removeDeclinedProof(proof)}>
                    <Text style={styles.viewProofText}>Remove</Text>
                  </TouchableOpacity>
                )}
              </View>
            ))
          )}
        </View>

                </View>
                </View>
              </ScrollView>
            </View>
          </View>
        </Modal>}

        <Modal
          visible={expandedPaymentsMenu === 'reports'}
          transparent
          animationType="slide"
          onRequestClose={() => setExpandedPaymentsMenu(null)}
        >
          <View style={styles.destinationOverlay}>
            <View style={styles.destinationCard}>
              <View style={styles.destinationHeader}>
                <Text style={styles.destinationTitle}>My Payment Reports</Text>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Close payment reports"
                  onPress={() => setExpandedPaymentsMenu(null)}
                  style={styles.destinationClose}
                >
                  <Ionicons name="close" size={21} color="#FFFFFF" />
                </TouchableOpacity>
              </View>

              <ScrollView
                style={styles.destinationScroll}
                contentContainerStyle={styles.destinationScrollContent}
                keyboardShouldPersistTaps="handled"
              >
                <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
                  <Text style={{ color: '#26352D', fontSize: 14, lineHeight: 20, marginBottom: 16 }}>
                    Review your contribution activity and generate a shareable statement.
                  </Text>

                  <Text style={styles.sectionTitle}>CLUB / STOKVEL</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 18 }}>
                    {!clubScoped && (
                      <TouchableOpacity
                        onPress={() => setReportGroup('all')}
                        style={{
                          paddingHorizontal: 13, paddingVertical: 9, borderRadius: 20,
                          backgroundColor: reportGroup === 'all' ? '#E4C447' : '#FFFFFF',
                          borderWidth: 1, borderColor: '#D8D8D8',
                        }}
                      >
                        <Text style={{ color: '#26352D', fontWeight: reportGroup === 'all' ? '700' : '500' }}>All clubs</Text>
                      </TouchableOpacity>
                    )}
                    {reportClubOptions.map(club => (
                      <TouchableOpacity
                        key={club.id}
                        onPress={() => setReportGroup(club.id)}
                        style={{
                          paddingHorizontal: 13, paddingVertical: 9, borderRadius: 20,
                          backgroundColor: reportGroup === club.id ? '#E4C447' : '#FFFFFF',
                          borderWidth: 1, borderColor: '#D8D8D8',
                        }}
                      >
                        <Text style={{ color: '#26352D', fontWeight: reportGroup === club.id ? '700' : '500' }}>
                          {club.name}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  <Text style={styles.sectionTitle}>REPORTING PERIOD</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
                    {([
                      ['weekly', 'Weekly'],
                      ['monthly', 'Monthly'],
                      ['yearly', 'Yearly'],
                      ['custom', 'Custom'],
                    ] as [MemberReportPeriod, string][]).map(([value, label]) => (
                      <TouchableOpacity
                        key={value}
                        onPress={() => setReportPeriod(value)}
                        style={{
                          paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20,
                          backgroundColor: reportPeriod === value ? '#26352D' : '#FFFFFF',
                          borderWidth: 1, borderColor: reportPeriod === value ? '#26352D' : '#D8D8D8',
                        }}
                      >
                        <Text style={{ color: reportPeriod === value ? '#FFFFFF' : '#26352D', fontWeight: '600' }}>
                          {label}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  {reportPeriod === 'custom' && (
                    <View style={{ flexDirection: 'row', gap: 10, marginBottom: 16 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: '#58615B', fontSize: 12, marginBottom: 5 }}>From (YYYY-MM-DD)</Text>
                        <TextInput
                          value={reportStartDate}
                          onChangeText={setReportStartDate}
                          placeholder="2026-11-01"
                          keyboardType="numbers-and-punctuation"
                          style={{ backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D8D8D8', borderRadius: 9, padding: 10, color: '#26352D' }}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: '#58615B', fontSize: 12, marginBottom: 5 }}>To (YYYY-MM-DD)</Text>
                        <TextInput
                          value={reportEndDate}
                          onChangeText={setReportEndDate}
                          placeholder="2026-11-27"
                          keyboardType="numbers-and-punctuation"
                          style={{ backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D8D8D8', borderRadius: 9, padding: 10, color: '#26352D' }}
                        />
                      </View>
                    </View>
                  )}

                  <Text style={styles.sectionTitle}>ACTIVITY STATUS</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 18 }}>
                    {([
                      ['all', 'All'],
                      ['confirmed', 'Confirmed'],
                      ['awaiting_confirmation', 'Awaiting confirmation'],
                      ['proof_declined', 'Declined'],
                    ] as [MemberReportStatus, string][]).map(([value, label]) => (
                      <TouchableOpacity
                        key={value}
                        onPress={() => setReportStatus(value)}
                        style={{
                          paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18,
                          backgroundColor: reportStatus === value ? '#E4C447' : '#FFFFFF',
                          borderWidth: 1, borderColor: '#D8D8D8',
                        }}
                      >
                        <Text style={{ color: '#26352D', fontSize: 12, fontWeight: reportStatus === value ? '700' : '500' }}>
                          {label}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  <View style={{ backgroundColor: '#FFFFFF', borderRadius: 12, padding: 13, marginBottom: 16, borderWidth: 1, borderColor: '#E4E4E4' }}>
                    <Text style={{ color: '#26352D', fontSize: 14, fontWeight: '700', marginBottom: 5 }}>
                      {reportPeriod === 'custom'
                        ? `${reportStartDate} to ${reportEndDate}`
                        : reportPeriod === 'weekly' ? 'Current week'
                        : reportPeriod === 'monthly' ? 'Current calendar month' : 'Current calendar year'}
                    </Text>
                    <Text style={{ color: '#68716B', fontSize: 12 }}>
                      Confirmed activity is dated by treasurer confirmation. Pending and declined proof activity is dated by proof submission.
                    </Text>
                  </View>

                  <Text style={styles.sectionTitle}>REPORT SUMMARY</Text>
                  {!reportClubSummaries.length ? (
                    <View style={{ padding: 18, backgroundColor: '#FFFFFF', borderRadius: 12, marginBottom: 16 }}>
                      <Text style={{ color: '#68716B', textAlign: 'center' }}>
                        No club contribution records are available.
                      </Text>
                    </View>
                  ) : reportClubSummaries.map(club => (
                    <View
                      key={club.id}
                      style={{ backgroundColor: '#FFFFFF', borderRadius: 12, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: '#E4E4E4' }}
                    >
                      <Text style={{ color: '#26352D', fontSize: 15, fontWeight: '700', marginBottom: 12 }}>
                        {club.name}
                      </Text>

                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}>
                        <Text style={{ color: '#58615B', fontSize: 12, flex: 1 }}>Confirmed in period</Text>
                        <Text style={{ color: '#26352D', fontWeight: '700' }}>{paymentMoney(club.confirmedTotal)}</Text>
                      </View>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 12 }}>
                        <Text style={{ color: '#58615B', fontSize: 12, flex: 1 }}>Current outstanding (not a payment)</Text>
                        <Text style={{ color: '#26352D', fontWeight: '700' }}>{paymentMoney(club.outstandingTotal)}</Text>
                      </View>

                      <View style={{ borderTopWidth: 1, borderTopColor: '#ECECEC', paddingTop: 10 }}>
                        <Text style={{ color: '#26352D', fontSize: 13, fontWeight: '700', marginBottom: 8 }}>
                          Activity ({club.activities.length})
                        </Text>
                        {!club.activities.length ? (
                          <Text style={{ color: '#68716B', fontSize: 12 }}>
                            No matching payment or proof activity in this period.
                          </Text>
                        ) : club.activities.map((item, index) => (
                          <View key={`${item.record.contribution_id || item.record.group_id}-${index}`} style={{ paddingVertical: 8, borderBottomWidth: index === club.activities.length - 1 ? 0 : 1, borderBottomColor: '#F0F0F0' }}>
                            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                              <Text style={{ color: '#26352D', fontWeight: '600', fontSize: 12, flex: 1 }}>
                                {new Date(Number(item.record.year), Number(item.record.month) - 1, 1)
                                  .toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' })}
                              </Text>
                              <Text style={{ color: item.status === 'confirmed' ? '#26352D' : '#8A6330', fontSize: 11, fontWeight: '700' }}>
                                {item.status === 'confirmed' ? 'Confirmed'
                                  : item.status === 'awaiting_confirmation' ? 'Awaiting confirmation' : 'Declined'}
                              </Text>
                            </View>
                            <Text style={{ color: '#68716B', fontSize: 11, marginTop: 4 }}>
                              Activity date: {reportDateLabel(item.activityDate?.toISOString())}
                            </Text>
                            {item.record.payment_reference ? (
                              <Text style={{ color: '#68716B', fontSize: 11, marginTop: 3 }}>
                                Member reference: {item.record.payment_reference}
                              </Text>
                            ) : null}
                            {item.record.reference_number ? (
                              <Text style={{ color: '#68716B', fontSize: 11, marginTop: 3 }}>
                                Proof reference: {item.record.reference_number}
                              </Text>
                            ) : null}
                            <Text style={{ color: '#26352D', fontSize: 12, marginTop: 4 }}>
                              {item.status === 'confirmed'
                                ? `Confirmed: ${paymentMoney(Number(item.record.confirmed_amount) || 0)}`
                                : item.status === 'awaiting_confirmation'
                                  ? 'Proof submitted; awaiting treasurer confirmation'
                                  : 'Proof declined; no confirmed payment recorded'}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </View>
                  ))}

                  {reportError ? (
                    <Text style={{ color: '#8A6330', fontSize: 12, marginBottom: 12 }}>
                      {reportError}
                    </Text>
                  ) : null}

                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="Generate and share PDF payment statement"
                    disabled={reportGenerating || !reportRange || !reportClubSummaries.length}
                    onPress={handleGenerateMemberStatement}
                    style={{
                      backgroundColor: reportGenerating || !reportRange || !reportClubSummaries.length ? '#A7AAA7' : '#26352D',
                      borderRadius: 11, paddingVertical: 15, paddingHorizontal: 16,
                      flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
                      marginBottom: 20,
                    }}
                  >
                    {reportGenerating
                      ? <ActivityIndicator color="#FFFFFF" />
                      : <Ionicons name="document-text-outline" size={19} color="#FFFFFF" />}
                    <Text style={{ color: '#FFFFFF', fontWeight: '700', marginLeft: 9 }}>
                      {reportGenerating ? 'Preparing statement…' : 'Generate & Share PDF'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            </View>
          </View>
        </Modal>

      </ScrollView>

      {/* Club Selection Modal */}
      <Modal
        visible={showClubModal && clubsOwner === requestContext}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowClubModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Group</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close Upload Proof of Payment" onPress={() => setShowClubModal(false)} style={styles.modalCloseButton}>
                <Ionicons name="close" size={22} color={Colors.white} />
              </TouchableOpacity>
            </View>
            <Text style={styles.modalSubtitle}>Choose which Group to upload proof for</Text>

            {loadingClubs ? (
              <ActivityIndicator size="large" color={Colors.mediumGreen} style={{ marginVertical: 20 }} />
            ) : clubs.length === 0 ? (
              <View style={styles.noClubsContainer}>
                <Ionicons name="checkmark-circle" size={48} color={Colors.mediumGreen} />
                <Text style={styles.noClubsText}>No Groups available</Text>
                <Text style={styles.noClubsSubtext}>You do not have an active Group available for proof upload.</Text>
              </View>
            ) : (
              <ScrollView style={styles.clubList}>
                {clubs.map((club) => (
                  <TouchableOpacity
                    key={club.id}
                    style={styles.clubItem}
                    onPress={() => handleSelectClub(club)}
                  >
                    <View style={styles.clubIcon}>
                      <Ionicons name="people" size={24} color={Colors.mediumGreen} />
                    </View>
                    <View style={styles.clubInfo}>
                      <Text style={styles.clubName}>{club.name}</Text>
                      <Text style={styles.clubAmount}>
                        {club.contribution_mode === 'flexible_goal' || club.group_type === 'travel'
                          ? 'Enter amount paid'
                          : 'Select a recorded contribution'}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={20} color={Colors.textMuted} />
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      {/* Flexible / Travel Contribution Amount Modal */}
      <Modal
        visible={selectedFlexibleClub !== null && flexibleOwner.current === recoveryContext}
        transparent={true}
        animationType="fade"
        onRequestClose={() => {
          ++operationTicket.current; uploadPending.current = false; setUploading(false);
          setSelectedFlexibleClub(null);
          setFlexibleAmount('');
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalOverlay}
        >
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Amount Paid</Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Close Amount Paid"
                style={styles.modalCloseButton}
                onPress={() => {
                  ++operationTicket.current; uploadPending.current = false; setUploading(false);
                  setSelectedFlexibleClub(null);
                  setFlexibleAmount('');
                }}
              >
                <Ionicons name="close" size={22} color={Colors.white} />
              </TouchableOpacity>
            </View>

            <Text style={styles.modalSubtitle}>
              Record a NEW current UTC-period contribution for {selectedFlexibleClub?.name}. This does not create a contribution for the selected historical month.
            </Text>

            <View style={styles.amountInputContainer}>
              <Text style={styles.currencyPrefix}>R</Text>
              <TextInput
                style={styles.amountInput}
                value={flexibleAmount}
                onChangeText={setFlexibleAmount}
                placeholder="0.00"
                keyboardType="decimal-pad"
                editable={!uploading}
              />
            </View>

            <TouchableOpacity
              style={styles.continueButton}
              onPress={handleFlexibleContribution}
              disabled={uploading}
            >
              {uploading ? (
                <ActivityIndicator color={Colors.white} />
              ) : (
                <Text style={styles.continueButtonText}>Continue to Upload Proof</Text>
              )}
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* View Proof Modal */}
      <Modal
        visible={viewingProof !== null && viewerOwner === actionContext}
        transparent={true}
        animationType="fade"
        onRequestClose={() => {
          ++viewSequence.current;
          setViewingProof(null);
          setProofImage(null);
        }}
      >
        <View style={styles.proofModalOverlay}>
          <View style={styles.proofModalContent}>
            <View style={styles.proofModalHeader}>
              <Text style={styles.proofModalTitle}>Proof of Payment</Text>
              <TouchableOpacity onPress={() => {
                ++viewSequence.current;
                setViewingProof(null);
                setProofImage(null);
              }}>
                <Ionicons name="close" size={28} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>

            {loadingProof ? (
              <View style={styles.proofLoading}>
                <ActivityIndicator size="large" color={Colors.mediumGreen} />
                <Text style={styles.proofLoadingText}>Loading proof image...</Text>
              </View>
            ) : proofImage ? (
              <>
                <Image
                  source={{ uri: proofImage }}
                  style={styles.proofImageDisplay}
                  resizeMode="contain"
                />
                <TouchableOpacity
                  style={styles.downloadButton}
                  onPress={handleDownloadProof}
                >
                  <Ionicons name="download" size={20} color={Colors.white} />
                  <Text style={styles.downloadButtonText}>Download / Share</Text>
                </TouchableOpacity>
              </>
            ) : (
              <View style={styles.proofLoading}>
                <Ionicons name="image-outline" size={48} color={Colors.textMuted} />
                <Text style={styles.proofLoadingText}>No proof image available</Text>
              </View>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  clubSection: { borderWidth: 1, borderColor: Colors.cardBorder, borderRadius: 12, overflow: 'hidden', marginBottom: 12 },
  clubRibbon: { backgroundColor: '#E4C447', borderColor: '#D2B13A', borderWidth: 1, padding: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  clubRibbonTitle: { color: '#26352D', fontWeight: '600', fontSize: 16, flex: 1, minWidth: 0 },
  clubOverview: { padding: 12, gap: 8, backgroundColor: '#FFF8E8' },
  contributionCounts: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  contributionDetailsAction: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  contributionDetailsLabel: { color: Colors.primary, fontSize: 15, fontWeight: '500' },
  proofCategories: { flexDirection: 'row', flexWrap: 'wrap', gap: 20, paddingHorizontal: 20, paddingBottom: 12 },

  destinationOverlay: {
    flex: 1,
    backgroundColor: 'rgba(30,35,42,0.94)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 28,
  },
  destinationCard: {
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
  destinationHeader: {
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
  destinationTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    flex: 1,
  },
  destinationClose: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#DD6542',
    alignItems: 'center',
    justifyContent: 'center',
  },
  destinationScroll: {
    flex: 1,
  },
  destinationScrollContent: {
    flexGrow: 1,
    paddingBottom: 18,
  },
  container: {
    flex: 1,
    backgroundColor: Colors.lightBackground,
  },
  header: {
    backgroundColor: '#D9D9D9',
    paddingBottom: 8,
    paddingHorizontal: 20,
  },
  headerLeft: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: '400',
    color: '#26352D',
  },
  headerSubtitle: {
    fontSize: 14,
    color: 'rgba(38, 53, 45, 0.8)',
    marginTop: 4,
  },
  headerTitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', minHeight: 44 },
  welcomeRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12 },
  greetingBlock: { flex: 1, minWidth: 0, justifyContent: 'center' },
  greeting: { fontSize: 25, lineHeight: 31, fontWeight: '400', color: '#4A4A4A' },
  greetingName: { fontSize: 30, lineHeight: 36, fontWeight: '400', color: '#000000', marginTop: 2 },
  headerDivider: { height: 1, backgroundColor: 'rgba(38,53,45,0.16)', marginTop: 10 },
  headerDateRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 8 },
  headerDate: { fontSize: 10, color: '#26352D', fontWeight: '700', letterSpacing: 1 },
  headerClubsLabel: { fontSize: 10, color: '#26352D', fontWeight: '700', letterSpacing: 1 },
  profileButton: { padding: 0, flexShrink: 0 },
  profileImage: {
    width: 148,
    height: 148,
    borderRadius: 74,
},
  profilePlaceholder: {
    width: 148,
    height: 148,
    borderRadius: 74,
    backgroundColor: Colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
},
  content: {
    flex: 1,
  },
  summaryCard: {
    backgroundColor: Colors.white,
    marginHorizontal: 16,
    marginTop: 16,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
  },
  monthHeading: { backgroundColor: '#D96540', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
  monthHeadingText: { color: Colors.white, fontWeight: '700', fontSize: 16 },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'flex-end',
  },
  summaryItem: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'flex-end',
  },
  summaryDivider: {
    width: 1,
    backgroundColor: Colors.cardBorder,
    alignSelf: 'stretch',
  },
  summaryLabel: {
    fontSize: 12,
    color: Colors.textSecondary,
    marginBottom: 6,
    textAlign: 'center',
    minHeight: 32,
  },
  summaryValue: {
    fontSize: 24,
    fontWeight: 'bold',
    color: Colors.textPrimary,
    textAlign: 'center',
  },
  confirmedValue: {
    color: Colors.statusPaid,
  },
  pendingValue: {
    color: Colors.gold,
  },
  section: {
    paddingHorizontal: 16,
    paddingTop: 24,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#26352D',
    marginBottom: 12,
  },
  emptyState: {
    flexGrow: 1,
    justifyContent: 'center',
    backgroundColor: Colors.white,
    padding: 32,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    alignItems: 'center',
  },
  contributionEmptyState: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    padding: 32,
    marginTop: 12,
  },
  emptyStateText: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.textSecondary,
    marginTop: 12,
  },
  emptyStateSubtext: {
    fontSize: 14,
    color: Colors.textMuted,
    marginTop: 4,
    textAlign: 'center',
  },
  proofCard: {
    backgroundColor: Colors.white,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    marginBottom: 12,
  },
  proofHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
    gap: 12,
  },
  proofInfo: {
    flex: 1,
  },
  proofGroupName: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.textPrimary,
    marginBottom: 2,
  },
  proofMonth: {
    fontSize: 12,
    color: Colors.textSecondary,
  },
  proofSearchInput: {
    minHeight: 46,
    marginBottom: 14,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    backgroundColor: Colors.white,
    color: Colors.textPrimary,
    fontSize: 14,
  },
  proofDetails: {
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: Colors.cardBorder,
    marginBottom: 12,
  },
  proofDetailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  proofDetailLabel: {
    fontSize: 14,
    color: Colors.textSecondary,
  },
  proofDetailValue: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.textPrimary,
  },
  proofActions: {
    flexDirection: 'row',
    gap: 12,
  },
  viewProofButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#343A40',
    backgroundColor: Colors.white,
  },
  viewProofText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#343A40',
  },
  infoBox: {
    flexDirection: 'row',
    backgroundColor: Colors.white,
    marginHorizontal: 24,
    marginTop: 16,
    marginBottom: 24,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    gap: 12,
  },
  infoText: {
    flex: 1,
  },
  infoTitle: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#26352D',
    marginBottom: 6,
  },
  infoBody: {
    fontSize: 13,
    color: Colors.textSecondary,
    lineHeight: 18,
  },
  uploadButton: {
    backgroundColor: Colors.coralAction, borderWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginHorizontal: 24,
    marginTop: 24,
    paddingVertical: 16,
    borderRadius: 12,
  },
  uploadButtonText: {
    color: Colors.white,
    fontSize: 16,
    fontWeight: 'bold',
    flexShrink: 1,
    textAlign: 'center',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.62)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 28,
  },
  modalContent: {
    width: '92%',
    maxWidth: 560,
    height: '75%',
    minHeight: '55%',
    maxHeight: '88%',
    backgroundColor: '#FFF8E8',
    borderColor: '#343A40',
    borderWidth: 3,
    borderRadius: 18,
    paddingTop: 0,
    paddingBottom: 20,
    overflow: 'hidden',
  },
  modalHeader: {
    minHeight: 58,
    backgroundColor: '#0F5257',
    marginTop: 10,
    marginHorizontal: 10,
    borderRadius: 12,
    marginBottom: 16,
    paddingLeft: 18,
    paddingRight: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#FFFFFF',
    flex: 1,
  },
  modalSubtitle: {
    fontSize: 14,
    color: Colors.textSecondary,
    paddingHorizontal: 24,
    marginBottom: 16,
  },
  amountInputContainer: {
    marginHorizontal: 24,
    marginBottom: 16,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    borderRadius: 12,
    backgroundColor: Colors.white,
    flexDirection: 'row',
    alignItems: 'center',
  },
  currencyPrefix: {
    fontSize: 18,
    color: Colors.textPrimary,
    marginRight: 4,
  },
  amountInput: {
    flex: 1,
    paddingVertical: 14,
    fontSize: 18,
    color: Colors.textPrimary,
  },
  continueButton: {
    marginHorizontal: 18,
    backgroundColor: '#343A40',
    paddingVertical: 16,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  continueButtonText: {
    color: Colors.white,
    fontSize: 16,
    fontWeight: '600',
  },
  modalCloseButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#C96B45',
    alignItems: 'center',
    justifyContent: 'center',
  },
  clubList: {
    paddingHorizontal: 18,
    flexGrow: 0,
  },
  clubItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#F0D7B5',
    padding: 16,
    borderRadius: 12,
    marginBottom: 12,
  },
  clubIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#FFF0E0',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  clubInfo: {
    flex: 1,
  },
  clubName: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.textPrimary,
    marginBottom: 4,
  },
  clubAmount: {
    fontSize: 14,
    color: '#C65D00',
    fontWeight: '500',
  },
  noClubsContainer: {
    alignItems: 'center',
    padding: 32,
  },
  noClubsText: {
    fontSize: 18,
    fontWeight: 'bold',
    color: Colors.mediumGreen,
    marginTop: 16,
  },
  noClubsSubtext: {
    fontSize: 14,
    color: Colors.textSecondary,
    marginTop: 8,
    textAlign: 'center',
  },
  // Proof View Modal Styles
  proofModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.9)',
    justifyContent: 'center',
    padding: 20,
  },
  proofModalContent: {
    backgroundColor: Colors.white,
    borderRadius: 16,
    overflow: 'hidden',
    maxHeight: '85%',
  },
  proofModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: Colors.cardBorder,
  },
  proofModalTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: Colors.textPrimary,
  },
  proofLoading: {
    padding: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
  proofLoadingText: {
    marginTop: 12,
    fontSize: 14,
    color: Colors.textSecondary,
  },
  proofImageDisplay: {
    width: '100%',
    height: 400,
    backgroundColor: Colors.lightBackground,
  },
  downloadButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Colors.mediumGreen,
    margin: 16,
    paddingVertical: 14,
    borderRadius: 12,
  },
  downloadButtonText: {
    color: Colors.white,
    fontSize: 16,
    fontWeight: 'bold',
  },
});
