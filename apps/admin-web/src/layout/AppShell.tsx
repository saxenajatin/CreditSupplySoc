import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  ArrowLeftRight, Book, Receipt, Store, ChartColumn, FileSpreadsheet, LayoutTemplate, Lock, PenLine, BadgePercent, Banknote, Bell, Bike, BookOpen, Building2, CalendarCheck, CalendarDays, MapPin, Scale, Wallet, CalendarClock, CheckSquare, ClipboardList, FileClock, FilePlus, HandCoins, Hash, Landmark, Languages,
  LayoutDashboard, ListTree, LogOut, Menu, MessageSquare, Percent, PiggyBank, RefreshCw, Repeat, ScrollText, Settings2, Shield, SlidersHorizontal, User, UserPlus, Users, Vault, X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useFmt, useSetupStatus, type Paged } from '../lib/hooks';
import { useAuth } from '../stores/auth';
import { useUi } from '../stores/ui';
import { AuthImage, Select } from '../components/ui';
import { LanguageSwitcher } from '../components/LanguageSwitcher';

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  permission: string;
  badge?: number;
}

function useNav(): { title: string; items: NavItem[] }[] {
  const { t } = useTranslation();
  const can = useAuth((s) => s.can);
  // Open customer-app requests waiting for staff, shown beside the menu item.
  const openRequests = useQuery({
    queryKey: ['service-requests-open'],
    queryFn: () => api.get<{ open: number }>('/service-requests/open-count'),
    enabled: can('serviceRequests.view'),
    refetchInterval: 120_000,
  });
  const ic = 'h-4 w-4';
  return [
    { title: '', items: [{ to: '/', label: t('nav:dashboard'), icon: <LayoutDashboard className={ic} />, permission: 'dashboard.view' }] },
    {
      title: t('nav:members'),
      items: [
        { to: '/members', label: t('nav:memberList'), icon: <Users className={ic} />, permission: 'members.view' },
        { to: '/members/new', label: t('nav:newMember'), icon: <UserPlus className={ic} />, permission: 'members.create' },
        { to: '/members/expiring', label: t('nav:expiringDocuments'), icon: <FileClock className={ic} />, permission: 'members.view' },
        { to: '/approvals', label: t('nav:approvals'), icon: <CheckSquare className={ic} />, permission: 'approvals.view' },
        { to: '/service-requests', label: t('nav:serviceRequests'), icon: <MessageSquare className={ic} />, permission: 'serviceRequests.view', badge: openRequests.data?.open },
      ],
    },
    {
      title: t('nav:counter'),
      items: [
        { to: '/counter', label: t('nav:counterCollection'), icon: <Store className={ic} />, permission: 'rd.collect|savings.deposit|loans.repay' },
        { to: '/counter/receipts', label: t('nav:counterReceipts'), icon: <Receipt className={ic} />, permission: 'members.view' },
      ],
    },
    {
      title: t('nav:savings'),
      items: [
        { to: '/savings/accounts', label: t('nav:savingsAccounts'), icon: <PiggyBank className={ic} />, permission: 'savings.view' },
        { to: '/savings/schemes', label: t('nav:savingsSchemes'), icon: <SlidersHorizontal className={ic} />, permission: 'savings.view' },
        { to: '/savings/interest', label: t('nav:savingsInterest'), icon: <Percent className={ic} />, permission: 'savings.view' },
      ],
    },
    {
      title: t('nav:rd'),
      items: [
        { to: '/rd/accounts', label: t('nav:rdAccounts'), icon: <Repeat className={ic} />, permission: 'rd.view' },
        { to: '/rd/schemes', label: t('nav:rdSchemes'), icon: <CalendarClock className={ic} />, permission: 'rd.view' },
        { to: '/rd/status', label: t('nav:rdStatus'), icon: <RefreshCw className={ic} />, permission: 'rd.view' },
      ],
    },
    {
      title: t('nav:fd'),
      items: [
        { to: '/fd/accounts', label: t('nav:fdAccounts'), icon: <Vault className={ic} />, permission: 'fd.view' },
        { to: '/fd/schemes', label: t('nav:fdSchemes'), icon: <SlidersHorizontal className={ic} />, permission: 'fd.view' },
        { to: '/fd/runs', label: t('nav:fdRuns'), icon: <RefreshCw className={ic} />, permission: 'fd.view' },
        { to: '/fd/reports', label: t('nav:fdReports'), icon: <ClipboardList className={ic} />, permission: 'fd.view' },
      ],
    },
    {
      title: t('nav:loans'),
      items: [
        { to: '/loans', label: t('nav:loanAccounts'), icon: <HandCoins className={ic} />, permission: 'loans.view' },
        { to: '/loans?new=1', label: t('nav:newLoan'), icon: <FilePlus className={ic} />, permission: 'loans.apply' },
        { to: '/loans/products', label: t('nav:loanProducts'), icon: <SlidersHorizontal className={ic} />, permission: 'loans.view' },
        { to: '/loans/runs', label: t('nav:loanRuns'), icon: <RefreshCw className={ic} />, permission: 'loans.view' },
        { to: '/loans/reports', label: t('nav:loanReports'), icon: <ClipboardList className={ic} />, permission: 'loans.view' },
      ],
    },
    {
      title: t('nav:agents'),
      items: [
        { to: '/agents', label: t('nav:agentList'), icon: <Bike className={ic} />, permission: 'agents.view' },
        { to: '/agents/collections', label: t('nav:agentCollections'), icon: <Wallet className={ic} />, permission: 'agents.view' },
        { to: '/agents/settlements', label: t('nav:agentSettlements'), icon: <Scale className={ic} />, permission: 'agents.view' },
        { to: '/agents/commissions', label: t('nav:agentCommissions'), icon: <BadgePercent className={ic} />, permission: 'agents.view' },
        { to: '/agents/attendance', label: t('nav:agentAttendance'), icon: <CalendarCheck className={ic} />, permission: 'agents.view' },
        { to: '/agents/areas', label: t('nav:agentAreas'), icon: <MapPin className={ic} />, permission: 'agents.view' },
        { to: '/agents/plans', label: t('nav:commissionPlans'), icon: <SlidersHorizontal className={ic} />, permission: 'agents.view' },
        { to: '/agents/reports', label: t('nav:agentReports'), icon: <ClipboardList className={ic} />, permission: 'agents.view' },
      ],
    },
    {
      title: t('nav:accounting'),
      items: [
        { to: '/accounting/vouchers', label: t('nav:vouchers'), icon: <ScrollText className={ic} />, permission: 'accounting.vouchers.view' },
        { to: '/accounting/manual-vouchers', label: t('nav:manualVouchers'), icon: <PenLine className={ic} />, permission: 'accounting.vouchers.view' },
        { to: '/accounting/books', label: t('nav:books'), icon: <Book className={ic} />, permission: 'accounting.books.view' },
        { to: '/accounting/statements', label: t('nav:statements'), icon: <ChartColumn className={ic} />, permission: 'accounting.books.view' },
        { to: '/accounting/bank-reconciliation', label: t('nav:bankReconciliation'), icon: <ArrowLeftRight className={ic} />, permission: 'accounting.books.view' },
        { to: '/accounting/day-close', label: t('nav:dayClose'), icon: <Lock className={ic} />, permission: 'accounting.books.view' },
        { to: '/accounting/accounts', label: t('nav:chartOfAccounts'), icon: <ListTree className={ic} />, permission: 'accounting.coa.view' },
        { to: '/accounting/mappings', label: t('nav:mappings'), icon: <BookOpen className={ic} />, permission: 'accounting.coa.view' },
        { to: '/accounting/bank-accounts', label: t('nav:bankAccounts'), icon: <Landmark className={ic} />, permission: 'bankAccounts.manage' },
      ],
    },
    {
      title: t('nav:reports'),
      items: [
        { to: '/reports', label: t('nav:reports'), icon: <FileSpreadsheet className={ic} />, permission: 'reports.view' },
        { to: '/reports/templates', label: t('nav:reportTemplates'), icon: <LayoutTemplate className={ic} />, permission: 'accounting.books.view' },
      ],
    },
    {
      title: t('nav:administration'),
      items: [
        { to: '/admin/society', label: t('nav:society'), icon: <Building2 className={ic} />, permission: 'society.view' },
        { to: '/admin/languages', label: t('nav:languages'), icon: <Languages className={ic} />, permission: 'society.view' },
        { to: '/admin/branches', label: t('nav:branches'), icon: <Banknote className={ic} />, permission: 'branches.view' },
        { to: '/admin/financial-years', label: t('nav:financialYears'), icon: <CalendarDays className={ic} />, permission: 'financialYears.view' },
        { to: '/admin/policies', label: t('nav:policies'), icon: <Settings2 className={ic} />, permission: 'settings.view' },
        { to: '/admin/number-series', label: t('nav:numberSeries'), icon: <Hash className={ic} />, permission: 'settings.view' },
        { to: '/admin/holidays', label: t('nav:holidays'), icon: <CalendarDays className={ic} />, permission: 'settings.view' },
        { to: '/admin/users', label: t('nav:users'), icon: <User className={ic} />, permission: 'users.view' },
        { to: '/admin/roles', label: t('nav:roles'), icon: <Shield className={ic} />, permission: 'roles.view' },
        { to: '/admin/login-history', label: t('nav:loginHistory'), icon: <ClipboardList className={ic} />, permission: 'audit.view' },
        { to: '/admin/activity', label: t('nav:activityLog'), icon: <ClipboardList className={ic} />, permission: 'audit.view' },
      ],
    },
  ];
}

function Sidebar() {
  const nav = useNav();
  const can = useAuth((s) => s.can);
  const { sidebarOpen, toggleSidebar } = useUi();
  const { data } = useSetupStatus();
  const fmt = useFmt();
  const { t } = useTranslation();
  const location = useLocation();
  // NavLink matches paths only, so a link with a query (e.g. /loans?new=1) would light up on every /loans/* page.
  const queryMatches = (q: string) => [...new URLSearchParams(q)].every(([k, v]) => new URLSearchParams(location.search).get(k) === v);
  const active = (to: string, isActive: boolean, siblings: NavItem[]) => {
    const [path, query] = to.split('?');
    if (query) return location.pathname === path && queryMatches(query);
    return isActive && !siblings.some((o) => o.to.startsWith(`${path}?`) && location.pathname === path && queryMatches(o.to.split('?')[1]));
  };
  return (
    <>
      {sidebarOpen && <div className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden" onClick={() => toggleSidebar(false)} />}
      <aside className={clsx('no-print fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-brand-900 text-slate-100 transition-transform lg:static lg:translate-x-0', sidebarOpen ? 'translate-x-0' : '-translate-x-full')}>
        <div className="flex items-center gap-2 border-b border-white/10 px-4 py-4">
          {data?.society?.logoFileId && <AuthImage fileId={data.society.logoFileId} alt="" className="h-8 w-8 rounded bg-white object-contain" />}
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-bold">{fmt.local(data?.society?.shortName ?? data?.society?.name, data?.society?.nameGu)}</div>
            <div className="truncate text-xs text-slate-300">{t('common:appName')}</div>
          </div>
          <button className="lg:hidden" onClick={() => toggleSidebar(false)} aria-label={t('common:close')}><X className="h-5 w-5" /></button>
        </div>
        <nav className="flex-1 overflow-y-auto px-2 py-3">
          {nav.map((section) => {
            const items = section.items.filter((i) => can(i.permission));
            if (!items.length) return null;
            return (
              <div key={section.title || 'main'} className="mb-3">
                {section.title && <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{section.title}</div>}
                {items.map((i) => (
                  <NavLink key={i.to} to={i.to} end={i.to === '/' || i.to === '/members' || i.to === '/loans' || i.to === '/agents'} onClick={() => toggleSidebar(false)}
                    className={({ isActive }) => clsx('flex items-center gap-2 rounded-md px-2 py-1.5 text-sm', active(i.to, isActive, items) ? 'bg-white/15 font-semibold text-white' : 'text-slate-200 hover:bg-white/10')}>
                    {i.icon}
                    <span className="truncate">{i.label}</span>
                    {!!i.badge && <span className="ml-auto rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white" aria-label={t('serviceRequests:openCount', { count: i.badge })}>{fmt.num(i.badge)}</span>}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
      </aside>
    </>
  );
}

interface FinancialYear { id: string; code: string; startDate: string; endDate: string; status: string }

function Topbar() {
  const { t } = useTranslation();
  const me = useAuth((s) => s.me);
  const can = useAuth((s) => s.can);
  const logout = useAuth((s) => s.logout);
  const { branchId, setBranch, financialYearId, setFinancialYear, toggleSidebar } = useUi();
  const fmt = useFmt();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [menu, setMenu] = useState(false);

  const fys = useQuery({ queryKey: ['financial-years'], queryFn: () => api.get<FinancialYear[]>('/financial-years'), enabled: can('financialYears.view') });
  const pending = useQuery({
    queryKey: ['approvals-count'],
    queryFn: () => api.get<Paged<unknown>>('/approvals', { pageSize: 1 }),
    enabled: can('approvals.view'),
    refetchInterval: 60_000,
  });

  // Default FY = the one containing today.
  useEffect(() => {
    if (!financialYearId && fys.data?.length) {
      const today = new Date().toISOString().slice(0, 10);
      const cur = fys.data.find((f) => f.startDate <= today && f.endDate >= today) ?? fys.data[0];
      setFinancialYear(cur.id);
    }
  }, [fys.data, financialYearId, setFinancialYear]);

  // Drop a remembered branch the user no longer has access to.
  useEffect(() => {
    if (branchId && me && !me.branches.some((b) => b.id === branchId)) setBranch(null);
  }, [branchId, me, setBranch]);

  const count = pending.data?.total ?? 0;
  return (
    <header className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2 no-print">
      <button className="rounded p-2 hover:bg-slate-100 lg:hidden" onClick={() => toggleSidebar()} aria-label={t('nav:menu')}><Menu className="h-5 w-5" /></button>
      <form className="min-w-[10rem] flex-1" onSubmit={(e) => { e.preventDefault(); if (search.trim()) navigate(`/members?q=${encodeURIComponent(search.trim())}`); }}>
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('nav:globalSearch')} aria-label={t('nav:globalSearch')}
          className="w-full max-w-md rounded-md border border-slate-300 px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none" />
      </form>
      <Select aria-label={t('nav:branch')} value={branchId ?? ''} onChange={(e) => setBranch(e.target.value || null)} className="w-auto py-1.5">
        {me?.allBranches && <option value="">{t('common:allBranches')}</option>}
        {!me?.allBranches && me && me.branches.length > 1 && <option value="">{t('common:allBranches')}</option>}
        {me?.branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {fmt.local(b.name, b.nameGu)}</option>)}
      </Select>
      {fys.data && (
        <Select aria-label={t('nav:financialYear')} value={financialYearId ?? ''} onChange={(e) => setFinancialYear(e.target.value)} className="w-auto py-1.5">
          {fys.data.map((f) => <option key={f.id} value={f.id}>{t('nav:financialYear')} {f.code}</option>)}
        </Select>
      )}
      <LanguageSwitcher compact />
      {can('approvals.view') && (
        <button onClick={() => navigate('/approvals')} className="relative rounded p-2 hover:bg-slate-100" aria-label={t('nav:notifications')}
          title={count ? t('nav:pendingApprovals', { count }) : t('nav:noNotifications')}>
          <Bell className="h-5 w-5" />
          {count > 0 && <span className="absolute -right-0.5 -top-0.5 rounded-full bg-red-600 px-1.5 text-[10px] font-bold text-white">{fmt.num(count)}</span>}
        </button>
      )}
      <div className="relative">
        <button onClick={() => setMenu((m) => !m)} className="flex items-center gap-2 rounded px-2 py-1 hover:bg-slate-100">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-600 text-xs font-bold text-white">{me?.user.fullName.slice(0, 1)}</span>
          <span className="hidden text-sm font-medium sm:inline">{fmt.local(me?.user.fullName, me?.user.fullNameGu)}</span>
        </button>
        {menu && (
          <div className="absolute right-0 mt-1 w-48 rounded-md border border-slate-200 bg-white py-1 shadow-lg" onMouseLeave={() => setMenu(false)}>
            <button className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => { setMenu(false); navigate('/profile'); }}><User className="h-4 w-4" />{t('auth:profile')}</button>
            <button className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => void logout()}><LogOut className="h-4 w-4" />{t('auth:signOut')}</button>
          </div>
        )}
      </div>
    </header>
  );
}

export function AppShell() {
  return (
    <div className="flex h-screen overflow-hidden bg-slate-50 print:block print:h-auto print:overflow-visible print:bg-white">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar />
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 print:overflow-visible print:p-0">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** The first menu entry the signed-in user may open (the landing page for roles without the dashboard). */
export function useFirstAllowedPage(): { to: string; label: string } | undefined {
  const nav = useNav();
  const can = useAuth((s) => s.can);
  return nav.flatMap((s) => s.items).find((i) => i.to !== '/' && can(i.permission));
}
