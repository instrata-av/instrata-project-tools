import { useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation, useParams } from 'react-router-dom';
import { ChangePassword } from './pages/ChangePassword';
import { FEATURES } from './config/featureFlags';
import { Layout } from './components/Layout';
import { Dashboard } from './pages/Dashboard';
import { ProjectsList } from './pages/ProjectsList';
import { ProjectNew } from './pages/ProjectNew';
import { ProjectHome } from './pages/ProjectHome';
import { ProjectOverview } from './pages/ProjectOverview';
import { SubmittalList } from './pages/SubmittalList';
import { SubmittalDetail } from './pages/SubmittalDetail';
import { RFIList } from './pages/RFIList';
import { ProjectWiki } from './pages/ProjectWiki';
import { CloseoutDashboard } from './pages/CloseoutDashboard';
import { OwnerManualPage } from './pages/OwnerManual';
import { SettingsPage } from './pages/SettingsPage';
import { AutoReviewPage } from './pages/AutoReview';
import { ReviewQueuePage } from './pages/ReviewQueue';
import { BidLevelingPage } from './pages/BidLevelingPage';
import { PersonalOpsPage } from './pages/PersonalOpsPage';
import { MyDayPage } from './pages/MyDayPage';
import { LeadFinderPage } from './pages/LeadFinderPage';
import { SystemHealthPage } from './pages/SystemHealthPage';
import { CutsheetReviewPage } from './pages/CutsheetReview';
import { CutsheetRepositoryPage } from './pages/CutsheetRepository';
import { CutsheetAuditPage } from './pages/CutsheetAudit';
import { CutsheetMyUploadsPage } from './pages/CutsheetMyUploads';
import { ProductsPage } from './pages/ProductsPage';
import { DirectoryPage } from './pages/DirectoryPage';
import { EffortSurveyPage } from './pages/EffortSurvey';
import { ScheduleMilestonesPage } from './pages/operations/ScheduleMilestones';
import { PurchasingListPage } from './pages/operations/PurchasingList';
import { PurchasingDetailPage } from './pages/operations/PurchasingDetail';
import { DocumentationPage } from './pages/DocumentationPage';
import { CoordinatorPage } from './pages/CoordinatorPage';
import { Login } from './pages/Login';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { isSupabaseConfigured } from './lib/supabase';
import { useSupabaseSync } from './hooks/useSupabaseSync';
import { FieldPage } from './pages/FieldPage';
import { FieldHome } from './pages/field/FieldHome';
import { FieldDirectory } from './pages/field/FieldDirectory';
import { FieldMyDay } from './pages/field/FieldMyDay';
import { FieldLayout } from './components/field/FieldShell';
import { storedUserId } from './lib/fieldUser';

function ProtectedRoute() {
  const { session, loading } = useAuth();
  const [passwordChanged, setPasswordChanged] = useState(false);

  // Show spinner while auth is resolving
  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-orange" />
      </div>
    );
  }

  // In demo mode (Supabase not configured), allow access
  if (!isSupabaseConfigured()) {
    return <Outlet />;
  }

  // If Supabase IS configured but no session, redirect to login
  if (!session) {
    return <Navigate to="/login" replace />;
  }

  // An admin set a temporary password: the person chooses their own first.
  if (session.user.user_metadata?.must_change_password && !passwordChanged) {
    return <ChangePassword onDone={() => setPasswordChanged(true)} />;
  }

  return <DataLoader />;
}

/**
 * Gate for the Instrata phone app (/field and its apps): signed in, but none of the
 * main app's full data load. With no signal and a sign-in saved on the phone it
 * still opens, so notes and My Day changes can be made offline and sent later.
 */
function FieldGate() {
  const { session, loading } = useAuth();
  const { pathname } = useLocation();
  const [passwordChanged, setPasswordChanged] = useState(false);
  const offlineUser = typeof navigator !== 'undefined' && navigator.onLine === false ? storedUserId() : null;
  if (offlineUser && !session) return <FieldLayout />;
  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen bg-navy">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-white" />
      </div>
    );
  }
  if (!isSupabaseConfigured()) return <FieldLayout />;
  if (!session) return <Navigate to={`/login?next=${encodeURIComponent(pathname)}`} replace />;
  if (session.user.user_metadata?.must_change_password && !passwordChanged) {
    return <ChangePassword onDone={() => setPasswordChanged(true)} />;
  }
  return <FieldLayout />;
}

/**
 * Rendered in place of a feature-flagged-off project tool so direct URLs
 * and stale bookmarks land on the project overview instead of a blank outlet.
 */
function FeatureOffRedirect() {
  const { projectId } = useParams();
  return <Navigate to={`/projects/${projectId}`} replace />;
}

/** Schedule & Milestones: on with its own flag; admins always see it. */
function ScheduleRoute() {
  const { isAdmin, loading } = useAuth();
  if (loading) return null;
  return FEATURES.schedule || isAdmin ? <ScheduleMilestonesPage /> : <FeatureOffRedirect />;
}

/**
 * Sits between auth confirmation and the child routes.
 * Fetches all Supabase data into the Zustand store before rendering.
 */
function DataLoader() {
  const { isLoading, isInitialized } = useSupabaseSync();

  if (isLoading || !isInitialized) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-3">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-orange" />
        <p className="text-sm text-gray-500">Loading project data…</p>
      </div>
    );
  }

  return <Outlet />;
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          {/* Public routes */}
          <Route path="/login" element={<Login />} />
          {/* Accounts are made by admins (Settings → Team Members); no self sign-up. */}
          <Route path="/register" element={<Navigate to="/login" replace />} />

          {/* Instrata phone app: its own gate, no main layout or full data load. */}
          <Route path="/field" element={<FieldGate />}>
            <Route index element={<FieldHome />} />
            <Route path="notes" element={<FieldPage />} />
            <Route path="directory" element={<FieldDirectory />} />
            <Route path="my-day" element={<FieldMyDay />} />
            <Route path="*" element={<Navigate to="/field" replace />} />
          </Route>

          {/* Protected routes */}
          <Route element={<ProtectedRoute />}>
            <Route element={<Layout />}>
              <Route index element={<Dashboard />} />
              <Route path="projects" element={<ProjectsList />} />
              <Route path="projects/new" element={<ProjectNew />} />
              <Route path="projects/:projectId" element={<ProjectHome />}>
                <Route index element={<ProjectOverview />} />
                <Route path="wiki" element={<ProjectWiki />} />
                <Route path="review" element={FEATURES.autoReview ? <AutoReviewPage /> : <FeatureOffRedirect />} />
                <Route path="submittals" element={<SubmittalList />} />
                <Route path="submittals/:submittalId" element={<SubmittalDetail />} />
                <Route path="rfis" element={<RFIList />} />
                <Route path="closeout" element={<CloseoutDashboard />} />
                <Route path="manual" element={FEATURES.ownerManual ? <OwnerManualPage /> : <FeatureOffRedirect />} />
                <Route path="bid-leveling" element={FEATURES.bidLeveling ? <BidLevelingPage /> : <FeatureOffRedirect />} />
                <Route path="pre-survey" element={<EffortSurveyPage kind="pre-sales" />} />
                <Route path="post-survey" element={<EffortSurveyPage kind="post-sales" />} />
                <Route path="schedule" element={<ScheduleRoute />} />
                <Route path="purchasing" element={FEATURES.operations ? <PurchasingListPage /> : <FeatureOffRedirect />} />
                <Route path="purchasing/:purchasingId" element={FEATURES.operations ? <PurchasingDetailPage /> : <FeatureOffRedirect />} />
              </Route>
              <Route path="products" element={<ProductsPage />} />
              <Route path="directory" element={<DirectoryPage />} />
              <Route path="documentation" element={<DocumentationPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="ops-queue" element={<CoordinatorPage />} />
              <Route path="my-day" element={<MyDayPage />} />
              <Route path="lead-finder" element={<LeadFinderPage />} />
              <Route path="system-health" element={<SystemHealthPage />} />

              {/* Routes below are not exposed in the sidebar but kept
                  reachable so the code remains warm and any deep links
                  (submittal upload confirmations, review action links,
                  etc.) still resolve. Cutsheet Review is surfaced from
                  the admin section on Dashboard instead. */}
              <Route path="review-queue" element={<ReviewQueuePage />} />
              <Route path="cutsheet-review" element={<CutsheetReviewPage />} />
              <Route path="cutsheet-repository" element={<CutsheetRepositoryPage />} />
              <Route path="cutsheet-audit" element={<CutsheetAuditPage />} />
              <Route path="cutsheet-my-uploads" element={<CutsheetMyUploadsPage />} />
              <Route path="personal-ops" element={<PersonalOpsPage />} />
            </Route>
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
