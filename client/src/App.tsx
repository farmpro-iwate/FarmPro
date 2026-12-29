import { FeedQrLabelsPage } from './pages/FeedQrLabelsPage';
import { QrContractPage } from './pages/QrContractPage';
import { rememberQrContractReturn, qrCheckoutReturnPath } from './utils/qrContractReturn';
import { QrPenPage } from './pages/QrPenPage';
import { QrPenManagementPage } from './pages/QrPenManagementPage';
import { QrLabelPrintPage } from './pages/QrLabelPrintPage';
import { QrScanPage } from './pages/QrScanPage';
import { rememberPendingQrLogin } from './utils/qrPendingLogin';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppLayout } from './components/AppLayout';
import { SupplyInventoryPage } from './pages/SupplyInventoryPage';
import { SupplyInventoryForm } from './pages/SupplyInventoryForm';
import { getStoredAuthUser, hasAuthToken } from './services/authClient';
import { Home } from './pages/Home';
import { PastDataEntryPage } from './pages/PastDataEntryPage';
import { AlertPage } from './pages/AlertPage';
import { CalendarPage } from './pages/CalendarPage';
import { HelpPage } from './pages/HelpPage';
import { AiHelpPage } from './pages/AiHelpPage';
import { SettingsPage } from './pages/SettingsPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { LogoutPage } from './pages/LogoutPage';
import { LineBillingPreviewRoute } from './pages/LineBillingPreviewRoute';
import { PaidPlanApplicationPage } from './pages/PaidPlanApplicationPage';
import { OperatorQrBankTransfersPage } from './pages/OperatorQrBankTransfersPage';
import { OperatorBankTransfersPage } from './pages/OperatorBankTransfersPage';
import { OperatorUsersPage } from './pages/OperatorUsersPage';
import { TermsPage, PrivacyPage, CommercePage } from './pages/LegalPages';
import { MastersPage } from './pages/MastersPage';
import { AnimalImportPage } from './pages/AnimalImportPage';
import { CattleList } from './pages/CattleList';
import { SoldCattleList } from './pages/SoldCattleList';
import { CattleForm } from './pages/CattleForm';
import { CattleDetail } from './pages/CattleDetail';
import { CalfList } from './pages/CalfList';
import { AnimalIdentityReviewPage } from './pages/AnimalIdentityReviewPage';
import { CalfForm } from './pages/CalfForm';
import { CalfDetail } from './pages/CalfDetail';
import { CalfFeedingWeaningList } from './pages/CalfFeedingWeaningList';
import { CalfFeedingWeaningEdit } from './pages/CalfFeedingWeaningEdit';
import { BreedingList } from './pages/BreedingList';
import { BreedingForm } from './pages/BreedingForm';
import { HeatRegistrationForm } from './pages/HeatRegistrationForm';
import { HistoricalScheduleEvidencePage } from './pages/HistoricalScheduleEvidencePage';
import { PlannedExecutionPage } from './pages/PlannedExecutionPage';
import { BreedingExecutionForm } from './pages/BreedingExecutionForm';
import { InseminationRegistrationForm } from './pages/InseminationRegistrationForm';
import { BreedingMethodSelect } from './pages/BreedingMethodSelect';
import { EmbryoTransferPlanForm } from './pages/EmbryoTransferPlanForm';
import { SynchronizationProgramForm } from './pages/SynchronizationProgramForm';
import { SynchronizationBreedingExecutionForm } from './pages/SynchronizationBreedingExecutionForm';
import { SynchronizationGroupProgressPage } from './pages/SynchronizationGroupProgressPage';
import { TodaySynchronizationTasksPage } from './pages/TodaySynchronizationTasksPage';
import { BulkSynchronizationTreatmentPage } from './pages/BulkSynchronizationTreatmentPage';
import { VaccineList } from './pages/VaccineList';
import { VaccineForm } from './pages/VaccineForm';
import { BlvList } from './pages/BlvList';
import { BlvForm } from './pages/BlvForm';
import { ScheduleList } from './pages/ScheduleList';
import { ScheduleForm } from './pages/ScheduleForm';
import { TreatmentList } from './pages/TreatmentList';
import { TreatmentForm } from './pages/TreatmentForm';
import { ReportPage } from './pages/ReportPage';
import { MaternalAnalysisPage } from './pages/MaternalAnalysisPage';
import { BackupPage } from './pages/BackupPage';
import { DeviceSyncPage } from './pages/DeviceSyncPage';
import { PrintMenu } from './pages/PrintMenu';
import { PrintPage } from './pages/PrintPage';
import { SalesList } from './pages/SalesList';
import { SalesForm } from './pages/SalesForm';
import { SalesEditForm } from './pages/SalesEditForm';
import { ManualSettlementReview } from './pages/ManualSettlementReview';
import { MarketShippingPlan } from './pages/MarketShippingPlan';
import { ExpenseList } from './pages/ExpenseList';
import { ExpenseForm } from './pages/ExpenseForm';
import { ExpenseEditForm } from './pages/ExpenseEditForm';
import { MonthlyBalancePage } from './pages/MonthlyBalancePage';
import { FeedingList } from './pages/FeedingList';
import { FeedingForm } from './pages/FeedingForm';
import { FeedingEditForm } from './pages/FeedingEditForm';
import { FeedInventoryList } from './pages/FeedInventoryList';
import { FeedInventoryForm } from './pages/FeedInventoryForm';
import { FeedInventoryEditForm } from './pages/FeedInventoryEditForm';
import { FeedInventoryStocktakePage } from './pages/FeedInventoryStocktakePage';
import { FeedingGuideList } from './pages/FeedingGuideList';
import { FeedingGuideForm } from './pages/FeedingGuideForm';
import { FeedingGuideEditForm } from './pages/FeedingGuideEditForm';
import { FeedingAlertActionList } from './pages/FeedingAlertActionList';
import { FeedingAlertActionForm } from './pages/FeedingAlertActionForm';
import { FeedingAlertActionEditForm } from './pages/FeedingAlertActionEditForm';
import { PregnancyCheckList } from './pages/PregnancyCheckList';
import { PregnancyCheckEdit } from './pages/PregnancyCheckEdit';
import { CalvingForm } from './pages/CalvingForm';
import { CalvingList } from './pages/CalvingList';
import { CalvingEditForm } from './pages/CalvingEditForm';
import { FatteningTransitionForm } from './pages/FatteningTransitionForm';
import { FatteningTransitionList } from './pages/FatteningTransitionList';
import { FatteningTransitionEditForm } from './pages/FatteningTransitionEditForm';
import { ActivityRecordForm } from './pages/ActivityRecordForm';
import { ActivityRecordList } from './pages/ActivityRecordList';
import { AnimalLifecycleForm } from './pages/AnimalLifecycleForm';

function RequireRegistration({ children }: { children: React.ReactNode }) {
  const registered = Boolean(getStoredAuthUser() && hasAuthToken());
  if (!registered && window.location.pathname === '/qr-management/scan') {
    // An unauthenticated QR link must not be lost across the sign-in flow.
    // Only the validated opaque token enters this-tab, time-limited storage.
    rememberPendingQrLogin(window.location.search, window.sessionStorage);
    // Remove the bearer-style locator from browser history before redirect.
    window.history.replaceState(window.history.state, '', '/qr-management/scan');
  }
  if (!registered && window.location.pathname === '/qr-contract') {
    rememberQrContractReturn(window.sessionStorage, window.location.search);
  }
  return registered ? <>{children}</> : <Navigate to="/login" replace />;
}

function VideoHelpLink({ href, label }: { href: string; label: string }) {
  const plan = getStoredAuthUser()?.plan ?? 'free';
  if (plan !== 'free') return null;

  return (
    <a href={href} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minHeight: 44, padding: '10px 16px', marginBottom: 12, borderRadius: 10, background: '#1976d2', color: '#fff', fontWeight: 800, textDecoration: 'none' }}>
      {label}
    </a>
  );
}

function AnimalImportWithVideoHelp() {
  return <><VideoHelpLink href="https://youtube.com/shorts/ecuoz-iw-dE" label="▶ 動画で見る（約30秒）" /><AnimalImportPage /></>;
}
function HeatRegistrationWithVideoHelp() {
  return <><VideoHelpLink href="https://youtube.com/shorts/MUvsORPGBgg" label="▶ 発情登録の動画を見る（約30秒）" /><HeatRegistrationForm /></>;
}
function BreedingMethodSelectWithVideoHelp() {
  return <><VideoHelpLink href="https://youtube.com/shorts/rz9yK7SGffg" label="▶ 種付登録の動画を見る（約30秒）" /><BreedingMethodSelect /></>;
}
function EmbryoTransferPlanWithVideoHelp() {
  return <><VideoHelpLink href="https://youtube.com/shorts/uiI0W72GoL8" label="▶ ET予定登録の動画を見る（約35秒）" /><EmbryoTransferPlanForm /></>;
}

function SettingsRoute() {
  const location = useLocation();
  const path = qrCheckoutReturnPath(location.search);
  return path ? <Navigate to={path} replace /> : <RequireRegistration><AppLayout><SettingsPage /></AppLayout></RequireRegistration>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/logout" element={<LogoutPage />} />
      <Route path="/terms" element={<AppLayout><TermsPage /></AppLayout>} />
      <Route path="/privacy" element={<AppLayout><PrivacyPage /></AppLayout>} />
      <Route path="/commerce" element={<AppLayout><CommercePage /></AppLayout>} />
      <Route path="/account/line-billing" element={<RequireRegistration><AppLayout><LineBillingPreviewRoute /></AppLayout></RequireRegistration>} />
      <Route path="/paid-plan" element={<RequireRegistration><AppLayout><PaidPlanApplicationPage /></AppLayout></RequireRegistration>} />
      <Route path="/operator/qr-bank-transfers" element={<RequireRegistration><AppLayout><OperatorQrBankTransfersPage /></AppLayout></RequireRegistration>} />
      <Route path="/operator/bank-transfers" element={<RequireRegistration><AppLayout><OperatorBankTransfersPage /></AppLayout></RequireRegistration>} />
      <Route path="/operator/users" element={<RequireRegistration><AppLayout><OperatorUsersPage /></AppLayout></RequireRegistration>} />
      <Route path="/" element={<RequireRegistration><AppLayout><Home /></AppLayout></RequireRegistration>} />
      <Route path="/qr-management/scan" element={<RequireRegistration><AppLayout><QrScanPage /></AppLayout></RequireRegistration>} />
      <Route path="/qr-management/labels" element={<RequireRegistration><AppLayout><QrLabelPrintPage /></AppLayout></RequireRegistration>} />
      <Route path="/qr-management" element={<RequireRegistration><AppLayout><QrPenManagementPage /></AppLayout></RequireRegistration>} />
      <Route path="/qr-management/pens/:penId" element={<RequireRegistration><AppLayout><QrPenPage /></AppLayout></RequireRegistration>} />
      <Route path="/alerts" element={<RequireRegistration><AppLayout><AlertPage /></AppLayout></RequireRegistration>} />
      <Route path="/calendar" element={<RequireRegistration><AppLayout><CalendarPage /></AppLayout></RequireRegistration>} />
      <Route path="/help" element={<RequireRegistration><AppLayout><HelpPage /></AppLayout></RequireRegistration>} />
      <Route path="/past-data-entry" element={<RequireRegistration><AppLayout><PastDataEntryPage /></AppLayout></RequireRegistration>} />
      <Route path="/ai-help" element={<RequireRegistration><AppLayout><AiHelpPage /></AppLayout></RequireRegistration>} />
      <Route path="/settings" element={<SettingsRoute />} />
      <Route path="/qr-contract" element={<RequireRegistration><AppLayout><QrContractPage /></AppLayout></RequireRegistration>} />
      <Route path="/masters" element={<RequireRegistration><AppLayout><MastersPage /></AppLayout></RequireRegistration>} />
      <Route path="/animal-import" element={<RequireRegistration><AppLayout><AnimalImportWithVideoHelp /></AppLayout></RequireRegistration>} />
      <Route path="/reports" element={<RequireRegistration><AppLayout><ReportPage /></AppLayout></RequireRegistration>} />
      <Route path="/analysis" element={<RequireRegistration><AppLayout><MaternalAnalysisPage /></AppLayout></RequireRegistration>} />
      <Route path="/print" element={<RequireRegistration><AppLayout><PrintMenu /></AppLayout></RequireRegistration>} />
      <Route path="/print/:kind" element={<RequireRegistration><AppLayout><PrintPage /></AppLayout></RequireRegistration>} />
      <Route path="/backups" element={<RequireRegistration><AppLayout><BackupPage /></AppLayout></RequireRegistration>} />
      <Route path="/supply-inventory" element={<RequireRegistration><AppLayout><SupplyInventoryPage /></AppLayout></RequireRegistration>} />
      <Route path="/supply-inventory/new" element={<RequireRegistration><AppLayout><SupplyInventoryForm /></AppLayout></RequireRegistration>} />
      <Route path="/device-sync" element={<RequireRegistration><AppLayout><DeviceSyncPage /></AppLayout></RequireRegistration>} />
      <Route path="/activities" element={<RequireRegistration><AppLayout><ActivityRecordList /></AppLayout></RequireRegistration>} />
      <Route path="/activities/new" element={<RequireRegistration><AppLayout><ActivityRecordForm mode="create" /></AppLayout></RequireRegistration>} />
      <Route path="/activities/:id/edit" element={<RequireRegistration><AppLayout><ActivityRecordForm mode="edit" /></AppLayout></RequireRegistration>} />
      <Route path="/animal-lifecycle/new" element={<RequireRegistration><AppLayout><AnimalLifecycleForm /></AppLayout></RequireRegistration>} />

      <Route path="/schedules" element={<RequireRegistration><AppLayout><ScheduleList /></AppLayout></RequireRegistration>} />
      <Route path="/schedules/new" element={<RequireRegistration><AppLayout><ScheduleForm mode="create" /></AppLayout></RequireRegistration>} />
      <Route path="/schedules/synchronization/new" element={<RequireRegistration><AppLayout><SynchronizationProgramForm /></AppLayout></RequireRegistration>} />
      <Route path="/schedules/synchronization/progress" element={<RequireRegistration><AppLayout><SynchronizationGroupProgressPage /></AppLayout></RequireRegistration>} />
      <Route path="/schedules/synchronization/today" element={<RequireRegistration><AppLayout><TodaySynchronizationTasksPage /></AppLayout></RequireRegistration>} />
      <Route path="/schedules/synchronization/bulk-treatment" element={<RequireRegistration><AppLayout><BulkSynchronizationTreatmentPage /></AppLayout></RequireRegistration>} />
      <Route path="/schedules/:id/evidence" element={<RequireRegistration><AppLayout><HistoricalScheduleEvidencePage /></AppLayout></RequireRegistration>} />
      <Route path="/schedules/:id/execute" element={<RequireRegistration><AppLayout><PlannedExecutionPage /></AppLayout></RequireRegistration>} />
      <Route path="/schedules/:id/edit" element={<RequireRegistration><AppLayout><ScheduleForm mode="edit" /></AppLayout></RequireRegistration>} />

      <Route path="/treatments" element={<RequireRegistration><AppLayout><TreatmentList /></AppLayout></RequireRegistration>} />
      <Route path="/hoof-care/new" element={<RequireRegistration><AppLayout><TreatmentForm mode="create" hoofEntry /></AppLayout></RequireRegistration>} />
      <Route path="/treatments/new" element={<RequireRegistration><AppLayout><TreatmentForm mode="create" /></AppLayout></RequireRegistration>} />
      <Route path="/treatments/:id/edit" element={<RequireRegistration><AppLayout><TreatmentForm mode="edit" /></AppLayout></RequireRegistration>} />

      <Route path="/cattle" element={<RequireRegistration><AppLayout><CattleList /></AppLayout></RequireRegistration>} />
      <Route path="/cattle/growing" element={<RequireRegistration><AppLayout><CattleList stageFilter="育成牛" /></AppLayout></RequireRegistration>} />
      <Route path="/cattle/sold" element={<RequireRegistration><AppLayout><SoldCattleList /></AppLayout></RequireRegistration>} />
      <Route path="/cattle/new" element={<RequireRegistration><AppLayout><CattleForm mode="create" /></AppLayout></RequireRegistration>} />
      <Route path="/cattle/:id" element={<RequireRegistration><AppLayout><CattleDetail /></AppLayout></RequireRegistration>} />
      <Route path="/cattle/:id/edit" element={<RequireRegistration><AppLayout><CattleForm mode="edit" /></AppLayout></RequireRegistration>} />

      <Route path="/animal-identity-review" element={<RequireRegistration><AppLayout><AnimalIdentityReviewPage /></AppLayout></RequireRegistration>} />
      <Route path="/calves" element={<RequireRegistration><AppLayout><CalfList /></AppLayout></RequireRegistration>} />
      <Route path="/calves/new" element={<RequireRegistration><AppLayout><CalfForm mode="create" /></AppLayout></RequireRegistration>} />
      <Route path="/calves/:id" element={<RequireRegistration><AppLayout><CalfDetail /></AppLayout></RequireRegistration>} />
      <Route path="/calves/:id/edit" element={<RequireRegistration><AppLayout><CalfForm mode="edit" /></AppLayout></RequireRegistration>} />
      <Route path="/calf-feeding-weaning" element={<RequireRegistration><AppLayout><CalfFeedingWeaningList /></AppLayout></RequireRegistration>} />
      <Route path="/calf-feeding-weaning/:id/edit" element={<RequireRegistration><AppLayout><CalfFeedingWeaningEdit /></AppLayout></RequireRegistration>} />

      <Route path="/breedings" element={<RequireRegistration><AppLayout><BreedingList /></AppLayout></RequireRegistration>} />
      <Route path="/breedings/new" element={<RequireRegistration><AppLayout><HeatRegistrationWithVideoHelp /></AppLayout></RequireRegistration>} />
      <Route path="/breedings/method" element={<RequireRegistration><AppLayout><BreedingMethodSelectWithVideoHelp /></AppLayout></RequireRegistration>} />
      <Route path="/breedings/insemination/new" element={<RequireRegistration><AppLayout><BreedingMethodSelectWithVideoHelp /></AppLayout></RequireRegistration>} />
      <Route path="/breedings/ai/new" element={<RequireRegistration><AppLayout><InseminationRegistrationForm /></AppLayout></RequireRegistration>} />
      <Route path="/breedings/transfer-plan/new" element={<RequireRegistration><AppLayout><EmbryoTransferPlanWithVideoHelp /></AppLayout></RequireRegistration>} />
      <Route path="/breedings/synchronization/:kind" element={<RequireRegistration><AppLayout><SynchronizationBreedingExecutionForm /></AppLayout></RequireRegistration>} />
      <Route path="/breedings/:id/insemination" element={<RequireRegistration><AppLayout><BreedingExecutionForm kind="insemination" /></AppLayout></RequireRegistration>} />
      <Route path="/breedings/:id/transfer" element={<RequireRegistration><AppLayout><BreedingExecutionForm kind="transfer" /></AppLayout></RequireRegistration>} />
      <Route path="/breedings/:id/edit" element={<RequireRegistration><AppLayout><BreedingForm mode="edit" /></AppLayout></RequireRegistration>} />
      <Route path="/breedings-advanced" element={<Navigate to="/breedings" replace />} />
      <Route path="/breedings-advanced/new" element={<Navigate to="/breedings/new" replace />} />

      <Route path="/vaccines" element={<RequireRegistration><AppLayout><VaccineList /></AppLayout></RequireRegistration>} />
      <Route path="/vaccines/new" element={<RequireRegistration><AppLayout><VaccineForm mode="create" /></AppLayout></RequireRegistration>} />
      <Route path="/vaccines/:id/edit" element={<RequireRegistration><AppLayout><VaccineForm mode="edit" /></AppLayout></RequireRegistration>} />

      <Route path="/blv" element={<RequireRegistration><AppLayout><BlvList /></AppLayout></RequireRegistration>} />
      <Route path="/blv/new" element={<RequireRegistration><AppLayout><BlvForm mode="create" /></AppLayout></RequireRegistration>} />
      <Route path="/blv/:id/edit" element={<RequireRegistration><AppLayout><BlvForm mode="edit" /></AppLayout></RequireRegistration>} />

      <Route path="/market-shipping-plan" element={<RequireRegistration><AppLayout><MarketShippingPlan /></AppLayout></RequireRegistration>} />
      <Route path="/sales" element={<RequireRegistration><AppLayout><SalesList /></AppLayout></RequireRegistration>} />
      <Route path="/sales/new" element={<RequireRegistration><AppLayout><SalesForm /></AppLayout></RequireRegistration>} />
      <Route path="/sales/:id/settlement" element={<RequireRegistration><AppLayout><ManualSettlementReview /></AppLayout></RequireRegistration>} />
      <Route path="/sales/:id/edit" element={<RequireRegistration><AppLayout><SalesEditForm /></AppLayout></RequireRegistration>} />
      <Route path="/fattening-transitions" element={<RequireRegistration><AppLayout><FatteningTransitionList /></AppLayout></RequireRegistration>} />
      <Route path="/fattening-transitions/new" element={<RequireRegistration><AppLayout><FatteningTransitionForm /></AppLayout></RequireRegistration>} />
      <Route path="/fattening-transitions/:id/edit" element={<RequireRegistration><AppLayout><FatteningTransitionEditForm /></AppLayout></RequireRegistration>} />
      <Route path="/expenses" element={<RequireRegistration><AppLayout><ExpenseList /></AppLayout></RequireRegistration>} />
      <Route path="/expenses/new" element={<RequireRegistration><AppLayout><ExpenseForm /></AppLayout></RequireRegistration>} />
      <Route path="/expenses/:id/edit" element={<RequireRegistration><AppLayout><ExpenseEditForm /></AppLayout></RequireRegistration>} />
      <Route path="/monthly-balance" element={<RequireRegistration><AppLayout><MonthlyBalancePage /></AppLayout></RequireRegistration>} />
      <Route path="/feedings" element={<RequireRegistration><AppLayout><FeedingList /></AppLayout></RequireRegistration>} />
      <Route path="/feedings/new" element={<RequireRegistration><AppLayout><FeedingForm /></AppLayout></RequireRegistration>} />
      <Route path="/feedings/:id/edit" element={<RequireRegistration><AppLayout><FeedingEditForm /></AppLayout></RequireRegistration>} />
      <Route path="/feed-inventory" element={<RequireRegistration><AppLayout><FeedInventoryList /></AppLayout></RequireRegistration>} />
      <Route path="/feed-inventory/qr-labels" element={<RequireRegistration><AppLayout><FeedQrLabelsPage /></AppLayout></RequireRegistration>} />
      <Route path="/feed-inventory/new" element={<RequireRegistration><AppLayout><FeedInventoryForm /></AppLayout></RequireRegistration>} />
      <Route path="/feed-inventory/stocktake" element={<RequireRegistration><AppLayout><FeedInventoryStocktakePage /></AppLayout></RequireRegistration>} />
      <Route path="/feed-inventory/:id/edit" element={<RequireRegistration><AppLayout><FeedInventoryEditForm /></AppLayout></RequireRegistration>} />
      <Route path="/feeding-guide" element={<RequireRegistration><AppLayout><FeedingGuideList /></AppLayout></RequireRegistration>} />
      <Route path="/feeding-guide/new" element={<RequireRegistration><AppLayout><FeedingGuideForm /></AppLayout></RequireRegistration>} />
      <Route path="/feeding-guide/:id/edit" element={<RequireRegistration><AppLayout><FeedingGuideEditForm /></AppLayout></RequireRegistration>} />
      <Route path="/feeding-alert-actions" element={<RequireRegistration><AppLayout><FeedingAlertActionList /></AppLayout></RequireRegistration>} />
      <Route path="/feeding-alert-actions/new" element={<RequireRegistration><AppLayout><FeedingAlertActionForm /></AppLayout></RequireRegistration>} />
      <Route path="/feeding-alert-actions/:id/edit" element={<RequireRegistration><AppLayout><FeedingAlertActionEditForm /></AppLayout></RequireRegistration>} />
      <Route path="/pregnancy-checks" element={<RequireRegistration><AppLayout><PregnancyCheckList /></AppLayout></RequireRegistration>} />
      <Route path="/pregnancy-checks/:id/edit" element={<RequireRegistration><AppLayout><PregnancyCheckEdit /></AppLayout></RequireRegistration>} />
      <Route path="/calvings" element={<RequireRegistration><AppLayout><CalvingList /></AppLayout></RequireRegistration>} />
      <Route path="/calvings/new" element={<RequireRegistration><AppLayout><CalvingForm /></AppLayout></RequireRegistration>} />
      <Route path="/calvings/:id/edit" element={<RequireRegistration><AppLayout><CalvingEditForm /></AppLayout></RequireRegistration>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}




