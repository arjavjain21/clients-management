import { CLIENT_EXPORT_COLUMNS } from '@/lib/clientColumns';
import { recordActivity } from '@/lib/activityLog';
import React, { useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, Filter, Download, Users, Settings, X, Clock, RotateCcw, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { useSidebarState } from '@/hooks/useSidebarState';
import { cn } from '@/lib/utils';
import { clientsApi, lookupsApi } from '@/lib/supabase-client';
import { supabase } from '@/integrations/supabase/client';
import { sendAssignmentEmail, notifyNewAssignments, NOTIFY_CC } from '@/lib/email';
import { getGlobalTotals, getFilteredTotals, getClientsPage } from '@/lib/clientsData';
import { diagnostics } from '@/lib/diagnostics';
import type { Client, ClientFilters, TeamMember } from '@/types/database';
import { ClientsTable } from '@/components/clients/ClientsTable';
import { ClientsFilters } from '@/components/clients/ClientsFilters';
import { BulkActions } from '@/components/clients/BulkActions';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { AppHeader } from '@/components/layout/AppHeader';
import { AppSidebar } from '@/components/layout/AppSidebar';
import { ClientEditDialog } from '@/components/clients/ClientEditDialog';
import { ClientCreateDialog } from '@/components/clients/ClientCreateDialog';
import { useRealtimeNotifications } from '@/hooks/useRealtimeNotifications';

const CLIENTS_PER_PAGE = 50;

export default function Clients() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [currentPage, setCurrentPage] = useState(0);
  const [filters, setFilters] = useState<ClientFilters>({});
  const [sortBy, setSortBy] = useState('client_name');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [selectedClients, setSelectedClients] = useState<Array<{ client_code: string; client_id: number }>>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useSidebarState();
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [sortByRecentUpdates, setSortByRecentUpdates] = useState(false);
  const [previousSort, setPreviousSort] = useState({ sortBy: 'client_name', sortOrder: 'asc' as 'asc' | 'desc' });

  // Enable realtime notifications
  useRealtimeNotifications();

  // Fetch clients data using centralized helpers
  const { data: clientsData, isLoading: clientsLoading, error: clientsError } = useQuery({
    queryKey: ['clients', filters, currentPage, sortBy, sortOrder],
    queryFn: async () => {
      return await getClientsPage(filters, currentPage, CLIENTS_PER_PAGE, sortBy, sortOrder);
    },
    staleTime: 30000, // 30 seconds
  });

  // Fetch global totals (unaffected by filters)
  const { data: globalTotals, isLoading: globalLoading } = useQuery({
    queryKey: ['metrics', 'global'],
    queryFn: getGlobalTotals,
    staleTime: 60000, // 1 minute
  });

  // Fetch filtered totals (affected by current filters)
  const { data: filteredTotals, isLoading: filteredLoading } = useQuery({
    queryKey: ['metrics', 'filtered', filters],
    queryFn: () => getFilteredTotals(filters),
    staleTime: 30000, // 30 seconds
  });

  // Fetch lookup data for filters
  const { data: teamMembers } = useQuery({
    queryKey: ['team-members'],
    queryFn: async () => {
      const result = await lookupsApi.getTeamMembers();
      if (result.error) throw result.error;
      return result.data as TeamMember[];
    },
  });

  const { data: relationshipStatuses } = useQuery({
    queryKey: ['relationship-statuses'],
    queryFn: async () => {
      const result = await lookupsApi.getRelationshipStatuses();
      if (result.error) throw result.error;
      return result.data;
    },
  });

  const { data: relationshipTypes } = useQuery({
    queryKey: ['relationship-types'],
    queryFn: async () => {
      const result = await lookupsApi.getRelationshipTypes();
      if (result.error) throw result.error;
      return result.data;
    },
  });

  // Handle filter updates
  const handleFiltersChange = (newFilters: ClientFilters) => {
    setFilters(newFilters);
    setCurrentPage(0); // Reset to first page when filters change
  };

  // Handle search
  const handleSearch = (term: string) => {
    setSearchTerm(term);
    const newFilters = { ...filters };
    if (term.trim()) {
      newFilters.search = term.trim();
    } else {
      delete newFilters.search;
    }
    setFilters(newFilters);
    setCurrentPage(0);
  };

  // Handle sorting
  const handleSort = (column: string) => {
    // If we're in "recent updates" mode and user clicks a column, exit that mode
    if (sortByRecentUpdates) {
      setSortByRecentUpdates(false);
    }
    
    if (sortBy === column) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(column);
      setSortOrder('asc');
    }
    setCurrentPage(0);
  };

  // Handle "Sort by recent updates" toggle
  const handleToggleRecentSort = () => {
    if (!sortByRecentUpdates) {
      // Store current sort before switching to recent
      setPreviousSort({ sortBy, sortOrder });
      setSortBy('updated_at');
      setSortOrder('desc');
      setSortByRecentUpdates(true);
    } else {
      // Restore previous sort
      setSortBy(previousSort.sortBy);
      setSortOrder(previousSort.sortOrder);
      setSortByRecentUpdates(false);
    }
    setCurrentPage(0);
  };

  // Handle pagination
  const handlePageChange = (page: number) => {
    setCurrentPage(page);
  };

  // CSV export of all filtered results (across all pages)
  const [exporting, setExporting] = useState(false);
  const handleExport = async () => {
    setExporting(true);
    try {
      const pageSize = 1000;
      let page = 0;
      const all: any[] = [];
      while (true) {
        const { data, count } = await getClientsPage(filters, page, pageSize, sortBy, sortOrder);
        all.push(...data);
        const total = count ?? all.length;
        if (all.length >= total || data.length === 0) break;
        page += 1;
        if (page > 200) throw new Error('Export exceeds the supported limit. Narrow your filters and try again.');
      }

      if (all.length === 0) {
        toast({ title: 'Nothing to export', description: 'No clients match the current filters.' });
        return;
      }

      const columns = CLIENT_EXPORT_COLUMNS;
      const escape = (v: any) => {
        if (v === null || v === undefined) return '';
        if (Array.isArray(v)) v = v.join('; ');
        else if (typeof v === 'object') v = JSON.stringify(v);
        const s = String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const csv = [
        columns.join(','),
        ...all.map(row => columns.map(c => escape(row[c])).join(','))
      ].join('\n');

      const filterParts: string[] = [];
      if (filters.search) filterParts.push(`search-${filters.search}`);
      if (filters.relationship_status) filterParts.push(`status-${filters.relationship_status}`);
      if (filters.relationship_type) filterParts.push(`type-${filters.relationship_type}`);
      if (filters.assigned_account_manager_id) filterParts.push('am');
      if (filters.assigned_inbox_manager_id) filterParts.push('im');
      if (filters.assigned_sdr_id) filterParts.push('sdr');
      if (filters.weekend_sending_mode) filterParts.push(`weekend-${filters.weekend_sending_mode}`);
      if (filters.weekly_target_type) filterParts.push(`target-${filters.weekly_target_type}`);
      if (filters.correspondence_category) filterParts.push(`cat-${filters.correspondence_category}`);
      const filterSlug = filterParts.length
        ? filterParts.join('_').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 80)
        : 'all';
      const date = new Date().toISOString().slice(0, 10);
      const filename = `clients_${filterSlug}_${all.length}rows_${date}.csv`;

      await recordActivity('clients.export_prepared', { row_count: all.length });

      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      toast({ title: 'Export complete', description: `${all.length} clients exported.` });
    } catch (e: any) {
      toast({ title: 'Export failed', description: e?.message ?? 'Unknown error', variant: 'destructive' });
    } finally {
      setExporting(false);
    }
  };

  // Handle bulk actions
  const handleBulkUpdate = async (updates: any) => {
    if (selectedClients.length === 0) {
      toast({
        title: "No clients selected",
        description: "Please select clients to update.",
        variant: "destructive",
      });
      return;
    }

    try {
      // Detect if target fields are being updated
      const targetFields = ['weekly_target', 'weekly_target_launch_date', 'monthly_booking_goal', 'closelix', 'bonus_pool_monthly'];
      const isTargetUpdate = targetFields.some(f => f in updates);

      const assignFields = [
        ['assigned_account_manager_id', 'am'],
        ['assigned_inbox_manager_id', 'im'],
        ['assigned_sdr_id', 'sdr'],
      ] as const;
      const isAssignUpdate = assignFields.some(([f]) => updates[f]);

      // Fetch current client data before update (for target emails + detecting real assignment changes)
      let clientAmMap: Record<string, { client_name: string; client_code: string; client_id: number; am_email: string; am_name: string }> = {};
      let beforeRows: any[] = [];
      if (isTargetUpdate || isAssignUpdate) {
        const keys = new Set(selectedClients.map(c => `${c.client_code}-${c.client_id}`));
        const { data: fetchedClients } = await supabase
          .from('clients')
          .select('client_code, client_id, client_name, client_company_name, assigned_account_manager_id, assigned_inbox_manager_id, assigned_sdr_id, assigned_account_manager_email, assigned_account_manager_name')
          .in('client_code', selectedClients.map(c => c.client_code))
          .in('client_id', selectedClients.map(c => c.client_id));
        beforeRows = (fetchedClients ?? []).filter((c: any) => keys.has(`${c.client_code}-${c.client_id}`));
      }

      await clientsApi.bulkUpdateClients({
        client_codes: selectedClients,
        updates
      });

      queryClient.invalidateQueries({ queryKey: ['clients'] });
      setSelectedClients([]);

      // Email newly assigned AM / IM / SDR (only where the assignee actually changed)
      if (isAssignUpdate) {
        const list: Parameters<typeof notifyNewAssignments>[0] = [];
        for (const c of beforeRows) {
          for (const [f, role] of assignFields) {
            if (updates[f] && updates[f] !== c[f]) list.push({ role, memberId: updates[f], client: c });
          }
        }
        notifyNewAssignments(list).catch(e => console.warn('Bulk assignment emails failed:', e));
      }

      // Target updates: email ONLY the account manager (after any AM change in the same update)
      if (isTargetUpdate) {
        let amOverride: { email: string; full_name: string } | null = null;
        if (updates.assigned_account_manager_id) {
          const { data: am } = await supabase.from('team_members').select('email, full_name').eq('id', updates.assigned_account_manager_id).maybeSingle();
          amOverride = am ?? null;
        }
        for (const c of beforeRows) {
          const email = amOverride?.email ?? c.assigned_account_manager_email;
          if (!email) continue;
          clientAmMap[`${c.client_code}-${c.client_id}`] = {
            client_name: c.client_name ?? '', client_code: c.client_code, client_id: c.client_id,
            am_email: email, am_name: amOverride?.full_name ?? c.assigned_account_manager_name ?? 'Account Manager',
          };
        }
        const { data: { user } } = await supabase.auth.getUser();
        const changedLines = targetFields
          .filter(f => f in updates)
          .map(f => `${f}: → ${updates[f] ?? '—'}`);
        const emailPromises = Object.values(clientAmMap).map(clientInfo => {
          const emailText = `Hi ${clientInfo.am_name},\n\nTargets have been updated for the following client(s) as part of a bulk update.\n\nClient Name: ${clientInfo.client_name || '-'}\nClient Code: ${clientInfo.client_code}\nClient ID: ${clientInfo.client_id}\n\nChanged targets:\n${changedLines.join('\n')}\n\nUpdated by: ${user?.email ?? 'Unknown'}\n\nRegards,\nOperations`;
          return sendAssignmentEmail({
            to: clientInfo.am_email,
            cc: NOTIFY_CC,
            subject: `Target updated for ${clientInfo.client_code}${clientInfo.client_name ? ` – ${clientInfo.client_name}` : ""}`,
            text: emailText,
          }).catch(e => console.warn('Failed to send bulk target email:', e));
        });
        Promise.all(emailPromises).catch(() => {});
      }

      toast({
        title: "Bulk update successful",
        description: `Updated ${selectedClients.length} client${selectedClients.length > 1 ? 's' : ''}.`,
      });
    } catch (error) {
      console.error('Bulk update error:', error);
      toast({
        title: "Bulk update failed",
        description: "There was an error updating the clients. Please try again.",
        variant: "destructive",
      });
    }
  };

  const clients = clientsData?.data as Client[] || [];
  const totalCount = clientsData?.count || 0;
  const totalPages = Math.ceil(totalCount / CLIENTS_PER_PAGE);

  // Dev-only diagnostics
  useEffect(() => {
    if (globalTotals && clientsData) {
      diagnostics.checkArrayLengthUsage(
        clientsData.pageCount, 
        clients.length, 
        'clients table count'
      );
      diagnostics.checkPaginatedCount(
        totalCount, 
        CLIENTS_PER_PAGE, 
        'total count vs page size'
      );
      diagnostics.verifyQueryPredicates(
        filters, 
        filters, 
        'stats vs table filters'
      );
    }
  }, [globalTotals, clientsData, clients.length, totalCount, filters]);

  if (clientsError) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Card className="p-6">
          <h2 className="text-lg font-semibold mb-2">Error loading clients</h2>
          <p className="text-muted-foreground">
            {clientsError.message || 'An unexpected error occurred'}
          </p>
        </Card>
      </div>
    );
  }

  return (
    <AuthGuard>
      <div className="min-h-screen bg-background">
        <AppSidebar 
          open={sidebarOpen} 
          onOpenChange={setSidebarOpen} 
          collapsed={collapsed}
          onCollapsedChange={setCollapsed}
        />
        
        <div className={cn(
          "flex flex-col transition-all duration-200 ease-in-out",
          collapsed ? "lg:pl-16" : "lg:pl-64"
        )}>
          <AppHeader onMenuClick={() => setSidebarOpen(!sidebarOpen)} />
          
          <main className="flex-1 p-6">
            <div className="mx-auto max-w-7xl space-y-6">
              {/* Page Header */}
              <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                <div>
                  <h1 className="text-3xl font-bold tracking-tight">Clients Admin</h1>
                  <p className="text-muted-foreground">
                    Manage client relationships, assignments, and settings
                  </p>
                </div>
                
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder="Search clients..."
                      value={searchTerm}
                      onChange={(e) => handleSearch(e.target.value)}
                      className="pl-10 w-64"
                    />
                    {searchTerm && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleSearch('')}
                        className="absolute right-1 top-1/2 transform -translate-y-1/2 h-6 w-6 p-0"
                      >
                        <X className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowFilters(!showFilters)}
                  >
                    <Filter className="h-4 w-4 mr-2" />
                    Filters
                  </Button>
                  <Button variant="outline" size="sm" onClick={handleExport} disabled={exporting}>
                    <Download className="h-4 w-4 mr-2" />
                    {exporting ? 'Exporting...' : 'Export'}
                  </Button>
                  <Button size="sm" onClick={() => setCreateOpen(true)}>
                    <Plus className="h-4 w-4 mr-2" />
                    New Client
                  </Button>
                </div>
              </div>

              {/* Stats Cards */}
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                <Card className="p-6">
                  <div className="flex items-center gap-2">
                    <Users className="h-5 w-5 text-primary" />
                    <h3 className="font-medium">Total Clients</h3>
                  </div>
                  <p className="text-2xl font-bold mt-2">
                    {globalLoading ? '...' : globalTotals?.total ?? 0}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">Global total</p>
                  {filteredTotals && Object.keys(filters).length > 0 && (
                    <p className="text-sm text-muted-foreground">
                      {filteredTotals.filteredTotal} match filters
                    </p>
                  )}
                </Card>
                
                <Card className="p-6">
                  <div className="flex items-center gap-2">
                    <Settings className="h-5 w-5 text-success" />
                    <h3 className="font-medium">Active</h3>
                  </div>
                  <p className="text-2xl font-bold mt-2">
                    {globalLoading ? '...' : globalTotals?.active ?? 0}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">Global total</p>
                </Card>
                
                <Card className="p-6">
                  <div className="flex items-center gap-2">
                    <div className="h-5 w-5 rounded bg-warning" />
                    <h3 className="font-medium">Inactive</h3>
                  </div>
                  <p className="text-2xl font-bold mt-2">
                    {globalLoading ? '...' : globalTotals?.inactive ?? 0}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">Global total</p>
                </Card>
                
                <Card className="p-6">
                  <div className="flex items-center gap-2">
                    <div className="h-5 w-5 rounded bg-muted" />
                    <h3 className="font-medium">On This Page</h3>
                  </div>
                  <p className="text-2xl font-bold mt-2">
                    {clientsLoading ? '...' : clientsData?.pageCount ?? 0}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">Current page</p>
                </Card>
              </div>

              {/* Main Content */}
              <div className="space-y-4">
                {/* Filters */}
                {showFilters && (
                  <ClientsFilters
                    filters={filters}
                    onFiltersChange={handleFiltersChange}
                    teamMembers={teamMembers || []}
                    relationshipStatuses={relationshipStatuses || []}
                    relationshipTypes={relationshipTypes || []}
                  />
                )}

                {/* Bulk Actions */}
                {selectedClients.length > 0 && (
                  <BulkActions
                    selectedCount={selectedClients.length}
                    onBulkUpdate={handleBulkUpdate}
                    onClearSelection={() => setSelectedClients([])}
                    teamMembers={teamMembers || []}
                  />
                )}

                {/* Table Controls */}
                <div className="flex items-center justify-between">
                  {/* Row Count Display */}
                  <div className="py-2" role="status" aria-live="polite">
                    <span className="text-sm text-muted-foreground">
                      Showing {clientsLoading ? '...' : clientsData?.pageCount ?? 0} of{' '}
                      {clientsLoading ? '...' : totalCount} 
                      {Object.keys(filters).length > 0 && filteredTotals && (
                        <span> (filtered from {globalTotals?.total ?? 0} total)</span>
                      )}
                    </span>
                    <span className="text-sm text-muted-foreground ml-4">
                      Page {currentPage + 1} of {totalPages}
                    </span>
                  </div>

                  {/* Sort by Recent Updates Button */}
                  <Button
                    variant={sortByRecentUpdates ? "default" : "outline"}
                    size="sm"
                    onClick={handleToggleRecentSort}
                    className="gap-2"
                    aria-pressed={sortByRecentUpdates}
                    aria-label={sortByRecentUpdates ? 'Stop sorting by recent updates' : 'Sort by recent updates'}
                  >
                    {sortByRecentUpdates ? (
                      <>
                        <RotateCcw className="h-4 w-4" />
                        Recent Updates
                      </>
                    ) : (
                      <>
                        <Clock className="h-4 w-4" />
                        Sort by Recent Updates
                      </>
                    )}
                  </Button>
                </div>

                {/* Clients Table */}
                <ClientsTable
                  clients={clients}
                  loading={clientsLoading}
                  selectedClients={selectedClients}
                  onSelectedClientsChange={setSelectedClients}
                  sortBy={sortBy}
                  sortOrder={sortOrder}
                  onSort={handleSort}
                  currentPage={currentPage}
                  totalPages={totalPages}
                  onPageChange={handlePageChange}
                  teamMembers={teamMembers || []}
                  onRowClick={setEditingClient}
                />
              </div>
              </div>
            </main>
          </div>
        </div>

        {/* Edit Dialog */}
        <ClientEditDialog
          client={editingClient}
          open={!!editingClient}
          onOpenChange={(open) => !open && setEditingClient(null)}
        />
        <ClientCreateDialog open={createOpen} onOpenChange={setCreateOpen} />
      </AuthGuard>
    );
  }