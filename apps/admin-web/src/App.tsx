import { useEffect, type ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from './stores/auth';
import { useSetupStatus } from './lib/hooks';
import { storedLanguage } from './lib/i18n';
import { Button, Card, Spinner, Toaster } from './components/ui';
import { AppShell, useFirstAllowedPage } from './layout/AppShell';
import { LoginPage } from './pages/auth/LoginPage';
import { ChangePasswordPage } from './pages/auth/ChangePasswordPage';
import { ProfilePage } from './pages/auth/ProfilePage';
import { SetupPage } from './pages/society/SetupPage';
import { DashboardPage } from './pages/DashboardPage';
import { SocietyProfilePage } from './pages/society/SocietyProfilePage';
import { LanguageSettingsPage } from './pages/society/LanguageSettingsPage';
import { BranchesPage } from './pages/society/BranchesPage';
import { FinancialYearsPage } from './pages/society/FinancialYearsPage';
import { PoliciesPage } from './pages/society/PoliciesPage';
import { NumberSeriesPage } from './pages/society/NumberSeriesPage';
import { HolidaysPage } from './pages/society/HolidaysPage';
import { UsersPage } from './pages/users/UsersPage';
import { RolesPage } from './pages/users/RolesPage';
import { LoginHistoryPage, ActivityLogPage } from './pages/users/AuditPages';
import { ApprovalsPage } from './pages/approvals/ApprovalsPage';
import { ApprovalDetailPage } from './pages/approvals/ApprovalDetailPage';
import { ServiceRequestsPage } from './pages/serviceRequests/ServiceRequestsPage';
import { ServiceRequestDetailPage } from './pages/serviceRequests/ServiceRequestDetailPage';
import { AccountsPage } from './pages/accounting/AccountsPage';
import { MappingsPage } from './pages/accounting/MappingsPage';
import { BankAccountsPage } from './pages/accounting/BankAccountsPage';
import { VouchersPage, VoucherDetailPage } from './pages/accounting/VouchersPage';
import { ManualVouchersPage, ManualVoucherFormPage, ManualVoucherDetailPage } from './pages/accounting/ManualVouchersPage';
import { BooksPage } from './pages/accounting/BooksPage';
import { StatementsPage } from './pages/accounting/StatementsPage';
import { BankReconciliationPage } from './pages/accounting/BankReconciliationPage';
import { DayClosePage } from './pages/accounting/DayClosePage';
import { MembersPage } from './pages/members/MembersPage';
import { MemberRegisterPage } from './pages/members/MemberRegisterPage';
import { MemberDetailPage } from './pages/members/MemberDetailPage';
import { ExpiringDocumentsPage } from './pages/members/ExpiringDocumentsPage';
import { SavingsSchemesPage } from './pages/savings/SchemesPage';
import { SavingsAccountsPage } from './pages/savings/SavingsAccountsPage';
import { SavingsAccountDetailPage } from './pages/savings/SavingsAccountDetailPage';
import { SavingsInterestPage } from './pages/savings/SavingsInterestPage';
import { RdAccountsPage } from './pages/rd/RdAccountsPage';
import { RdAccountDetailPage } from './pages/rd/RdAccountDetailPage';
import { RdSchemesPage } from './pages/rd/RdSchemesPage';
import { RdStatusPage } from './pages/rd/RdStatusPage';
import { FdAccountsPage } from './pages/fd/FdAccountsPage';
import { FdAccountDetailPage } from './pages/fd/FdAccountDetailPage';
import { FdSchemesPage } from './pages/fd/FdSchemesPage';
import { FdRunsPage } from './pages/fd/FdRunsPage';
import { FdReportsPage } from './pages/fd/FdReportsPage';
import { LoansPage } from './pages/loans/LoansPage';
import { LoanDetailPage } from './pages/loans/LoanDetailPage';
import { LoanProductsPage } from './pages/loans/LoanProductsPage';
import { LoanRunsPage } from './pages/loans/LoanRunsPage';
import { LoanReportsPage } from './pages/loans/LoanReportsPage';
import { AgentsPage } from './pages/agents/AgentsPage';
import { AgentDetailPage } from './pages/agents/AgentDetailPage';
import { AgentAreasPage } from './pages/agents/AgentAreasPage';
import { CommissionPlansPage } from './pages/agents/CommissionPlansPage';
import { CollectionsPage } from './pages/agents/CollectionsPage';
import { SettlementsPage, SettlementDetailPage } from './pages/agents/SettlementsPage';
import { CommissionsPage } from './pages/agents/CommissionsPage';
import { AttendancePage } from './pages/agents/AttendancePage';
import { AgentReportsPage } from './pages/agents/AgentReportsPage';
import { ReceiptVerifyPage } from './pages/agents/ReceiptVerifyPage';
import { CounterCollectionPage } from './pages/counter/CounterCollectionPage';
import { CounterReceiptsPage } from './pages/counter/CounterReceiptsPage';
import { ReportsPage } from './pages/reports/ReportsPage';
import { ReportTemplatesPage } from './pages/reports/ReportTemplatesPage';

/**
 * Shows the page only with the permission. Without it the home page forwards to the first page the role may open
 * (a field agent has no dashboard), and any other page explains that the role does not include it.
 */
/** The in-app path a signed-out visit was redirected from (state.from), or home. Only same-app paths are followed. */
function returnPath(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && !from.startsWith('/login') ? from : '/';
}

function Guard({ permission, children, home }: { permission?: string; children: ReactNode; home?: boolean }) {
  const { t } = useTranslation();
  const can = useAuth((s) => s.can);
  const first = useFirstAllowedPage();
  if (!permission || can(permission)) return <>{children}</>;
  if (home && first) return <Navigate to={first.to} replace />;
  return (
    <Card title={t('common:noAccessTitle')}>
      <p className="text-sm text-slate-700">{t('common:noAccessBody')}</p>
      {first && <Link to={first.to} className="mt-3 inline-block"><Button variant="secondary">{t('common:goTo', { page: first.label })}</Button></Link>}
    </Card>
  );
}

export function App() {
  const { status, me, restore } = useAuth();
  const { i18n } = useTranslation();
  const setup = useSetupStatus();
  const location = useLocation();

  // The public receipt page needs no session: restoring one would only call /auth/refresh (a 401 for most visitors,
  // and it counts against the per-IP refresh limit shared with staff on the same network).
  const isPublic = location.pathname.startsWith('/verify/receipt/');
  useEffect(() => {
    if (!isPublic) void restore();
  }, [restore, isPublic]);

  // First visit on this device: use the society's default language (user choice always wins).
  useEffect(() => {
    const d = setup.data?.society?.defaultLanguage;
    if (d && !storedLanguage() && i18n.language !== d) void i18n.changeLanguage(d);
  }, [setup.data, i18n]);

  // Signed-in users get their saved profile language on a device without a local choice.
  useEffect(() => {
    const pref = me?.user.preferredLanguage;
    if (pref && !storedLanguage() && i18n.language !== pref) void i18n.changeLanguage(pref);
  }, [me, i18n]);

  // Public receipt verification (QR on agent receipts): no sign-in, never redirected to the login page.
  if (isPublic) {
    return (
      <Routes>
        <Route path="/verify/receipt/:token" element={<ReceiptVerifyPage />} />
      </Routes>
    );
  }

  if (status === 'loading' || setup.isLoading) return <Spinner />;

  if (status !== 'authenticated') {
    return (
      <>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname + location.search }} />} />
        </Routes>
        <Toaster />
      </>
    );
  }
  if (me?.user.mustChangePassword) {
    return (
      <>
        <ChangePasswordPage forced />
        <Toaster />
      </>
    );
  }
  if (setup.data && !setup.data.configured) {
    return (
      <>
        <SetupPage />
        <Toaster />
      </>
    );
  }

  return (
    <>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Guard permission="dashboard.view" home><DashboardPage /></Guard>} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="members" element={<Guard permission="members.view"><MembersPage /></Guard>} />
          <Route path="members/new" element={<Guard permission="members.create"><MemberRegisterPage /></Guard>} />
          <Route path="members/expiring" element={<Guard permission="members.view"><ExpiringDocumentsPage /></Guard>} />
          <Route path="members/:id" element={<Guard permission="members.view"><MemberDetailPage /></Guard>} />
          <Route path="counter" element={<Guard permission="rd.collect|savings.deposit|loans.repay"><CounterCollectionPage /></Guard>} />
          <Route path="counter/receipts" element={<Guard permission="members.view"><CounterReceiptsPage /></Guard>} />
          <Route path="savings/accounts" element={<Guard permission="savings.view"><SavingsAccountsPage /></Guard>} />
          <Route path="savings/accounts/:id" element={<Guard permission="savings.view"><SavingsAccountDetailPage /></Guard>} />
          <Route path="savings/schemes" element={<Guard permission="savings.view"><SavingsSchemesPage /></Guard>} />
          <Route path="savings/interest" element={<Guard permission="savings.view"><SavingsInterestPage /></Guard>} />
          <Route path="rd/accounts" element={<Guard permission="rd.view"><RdAccountsPage /></Guard>} />
          <Route path="rd/accounts/:id" element={<Guard permission="rd.view"><RdAccountDetailPage /></Guard>} />
          <Route path="rd/schemes" element={<Guard permission="rd.view"><RdSchemesPage /></Guard>} />
          <Route path="rd/status" element={<Guard permission="rd.view"><RdStatusPage /></Guard>} />
          <Route path="fd/accounts" element={<Guard permission="fd.view"><FdAccountsPage /></Guard>} />
          <Route path="fd/accounts/:id" element={<Guard permission="fd.view"><FdAccountDetailPage /></Guard>} />
          <Route path="fd/schemes" element={<Guard permission="fd.view"><FdSchemesPage /></Guard>} />
          <Route path="fd/runs" element={<Guard permission="fd.view"><FdRunsPage /></Guard>} />
          <Route path="fd/reports" element={<Guard permission="fd.view"><FdReportsPage /></Guard>} />
          <Route path="loans" element={<Guard permission="loans.view"><LoansPage /></Guard>} />
          <Route path="loans/products" element={<Guard permission="loans.view"><LoanProductsPage /></Guard>} />
          <Route path="loans/runs" element={<Guard permission="loans.view"><LoanRunsPage /></Guard>} />
          <Route path="loans/reports" element={<Guard permission="loans.view"><LoanReportsPage /></Guard>} />
          <Route path="loans/:id" element={<Guard permission="loans.view"><LoanDetailPage /></Guard>} />
          <Route path="agents" element={<Guard permission="agents.view"><AgentsPage /></Guard>} />
          <Route path="agents/collections" element={<Guard permission="agents.view"><CollectionsPage /></Guard>} />
          <Route path="agents/settlements" element={<Guard permission="agents.view"><SettlementsPage /></Guard>} />
          <Route path="agents/settlements/:id" element={<Guard permission="agents.view"><SettlementDetailPage /></Guard>} />
          <Route path="agents/commissions" element={<Guard permission="agents.view"><CommissionsPage /></Guard>} />
          <Route path="agents/attendance" element={<Guard permission="agents.view"><AttendancePage /></Guard>} />
          <Route path="agents/areas" element={<Guard permission="agents.view"><AgentAreasPage /></Guard>} />
          <Route path="agents/plans" element={<Guard permission="agents.view"><CommissionPlansPage /></Guard>} />
          <Route path="agents/reports" element={<Guard permission="agents.view"><AgentReportsPage /></Guard>} />
          <Route path="agents/:id" element={<Guard permission="agents.view"><AgentDetailPage /></Guard>} />
          <Route path="approvals" element={<Guard permission="approvals.view"><ApprovalsPage /></Guard>} />
          <Route path="approvals/:id" element={<Guard permission="approvals.view"><ApprovalDetailPage /></Guard>} />
          <Route path="service-requests" element={<Guard permission="serviceRequests.view"><ServiceRequestsPage /></Guard>} />
          <Route path="service-requests/:id" element={<Guard permission="serviceRequests.view"><ServiceRequestDetailPage /></Guard>} />
          <Route path="accounting/accounts" element={<Guard permission="accounting.coa.view"><AccountsPage /></Guard>} />
          <Route path="accounting/mappings" element={<Guard permission="accounting.coa.view"><MappingsPage /></Guard>} />
          <Route path="accounting/bank-accounts" element={<Guard permission="bankAccounts.manage"><BankAccountsPage /></Guard>} />
          <Route path="accounting/vouchers" element={<Guard permission="accounting.vouchers.view"><VouchersPage /></Guard>} />
          <Route path="accounting/vouchers/:id" element={<Guard permission="accounting.vouchers.view"><VoucherDetailPage /></Guard>} />
          <Route path="accounting/manual-vouchers" element={<Guard permission="accounting.vouchers.view"><ManualVouchersPage /></Guard>} />
          <Route path="accounting/manual-vouchers/new" element={<Guard permission="accounting.vouchers.view"><ManualVoucherFormPage /></Guard>} />
          <Route path="accounting/manual-vouchers/:id" element={<Guard permission="accounting.vouchers.view"><ManualVoucherDetailPage /></Guard>} />
          <Route path="accounting/books" element={<Guard permission="accounting.books.view"><BooksPage /></Guard>} />
          <Route path="accounting/statements" element={<Guard permission="accounting.books.view"><StatementsPage /></Guard>} />
          <Route path="reports" element={<Guard permission="reports.view"><ReportsPage /></Guard>} />
          <Route path="reports/templates" element={<Guard permission="accounting.books.view"><ReportTemplatesPage /></Guard>} />
          <Route path="accounting/bank-reconciliation" element={<Guard permission="accounting.books.view"><BankReconciliationPage /></Guard>} />
          <Route path="accounting/day-close" element={<Guard permission="accounting.books.view"><DayClosePage /></Guard>} />
          <Route path="admin/society" element={<Guard permission="society.view"><SocietyProfilePage /></Guard>} />
          <Route path="admin/languages" element={<Guard permission="society.view"><LanguageSettingsPage /></Guard>} />
          <Route path="admin/branches" element={<Guard permission="branches.view"><BranchesPage /></Guard>} />
          <Route path="admin/financial-years" element={<Guard permission="financialYears.view"><FinancialYearsPage /></Guard>} />
          <Route path="admin/policies" element={<Guard permission="settings.view"><PoliciesPage /></Guard>} />
          <Route path="admin/number-series" element={<Guard permission="settings.view"><NumberSeriesPage /></Guard>} />
          <Route path="admin/holidays" element={<Guard permission="settings.view"><HolidaysPage /></Guard>} />
          <Route path="admin/users" element={<Guard permission="users.view"><UsersPage /></Guard>} />
          <Route path="admin/roles" element={<Guard permission="roles.view"><RolesPage /></Guard>} />
          <Route path="admin/login-history" element={<Guard permission="audit.view"><LoginHistoryPage /></Guard>} />
          <Route path="admin/activity" element={<Guard permission="audit.view"><ActivityLogPage /></Guard>} />
          {/* Just signed in: back to the page that sent the user to sign-in, if any. */}
          <Route path="login" element={<Navigate to={returnPath(location.state)} replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      <Toaster />
    </>
  );
}
