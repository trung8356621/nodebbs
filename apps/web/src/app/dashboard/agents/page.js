'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  Bot,
  Plus,
  KeyRound,
  RotateCw,
  Ban,
  CheckCircle2,
  Copy,
  Users,
  Activity,
  ShieldAlert,
  Loader2,
  Eye,
} from 'lucide-react';
import { toast } from 'sonner';
import { adminAgentsApi } from '@/lib/api';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export default function DashboardAgentsPage() {
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Create Agent dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    name: '',
    description: '',
    rateLimitMax: '120',
    maxAccounts: '',
    tokenLabel: 'primary',
  });

  // One-time plaintext token reveal dialog
  const [revealedToken, setRevealedToken] = useState(null);

  const loadAgents = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminAgentsApi.list();
      setAgents(res.items || []);
    } catch (error) {
      toast.error(error?.message || 'Failed to load AI Agents');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id) => {
    if (!id) return;
    setDetailLoading(true);
    try {
      const res = await adminAgentsApi.get(id);
      setDetail(res);
    } catch (error) {
      toast.error(error?.message || 'Failed to load Agent details');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAgents();
  }, [loadAgents]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) {
      toast.error('Agent name is required');
      return;
    }
    setCreating(true);
    try {
      const res = await adminAgentsApi.create({
        name: form.name.trim(),
        description: form.description.trim() || null,
        rateLimitMax: Number(form.rateLimitMax) || 120,
        maxAccounts: form.maxAccounts ? Number(form.maxAccounts) : null,
        issueInitialToken: true,
        tokenLabel: form.tokenLabel.trim() || 'primary',
      });
      toast.success('Agent created');
      setCreateOpen(false);
      setForm({ name: '', description: '', rateLimitMax: '120', maxAccounts: '', tokenLabel: 'primary' });
      if (res.token?.plaintextToken) {
        setRevealedToken({
          agentName: res.agent.name,
          token: res.token.plaintextToken,
          label: res.token.label,
        });
      }
      await loadAgents();
      if (res.agent?.id) setSelectedId(res.agent.id);
    } catch (error) {
      toast.error(error?.message || 'Failed to create Agent');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleAgentStatus = async (agent) => {
    const nextStatus = agent.status === 'active' ? 'disabled' : 'active';
    try {
      await adminAgentsApi.update(agent.id, { status: nextStatus });
      toast.success(`Agent ${nextStatus === 'active' ? 'enabled' : 'disabled'}`);
      await loadAgents();
      if (selectedId === agent.id) await loadDetail(agent.id);
    } catch (error) {
      toast.error(error?.message || 'Failed to update Agent status');
    }
  };

  const handleIssueToken = async (agentId) => {
    try {
      const res = await adminAgentsApi.issueToken(agentId, { label: `token-${Date.now()}` });
      if (res.token?.plaintextToken) {
        setRevealedToken({
          agentName: detail?.agent?.name || `Agent #${agentId}`,
          token: res.token.plaintextToken,
          label: res.token.label,
        });
      }
      await loadAgents();
      await loadDetail(agentId);
    } catch (error) {
      toast.error(error?.message || 'Failed to issue token');
    }
  };

  const handleRotateToken = async (agentId, tokenId) => {
    try {
      const res = await adminAgentsApi.rotateToken(agentId, tokenId, {});
      toast.success('Token rotated; old token revoked');
      if (res.token?.plaintextToken) {
        setRevealedToken({
          agentName: detail?.agent?.name || `Agent #${agentId}`,
          token: res.token.plaintextToken,
          label: res.token.label,
        });
      }
      await loadAgents();
      await loadDetail(agentId);
    } catch (error) {
      toast.error(error?.message || 'Failed to rotate token');
    }
  };

  const handleRevokeToken = async (agentId, tokenId) => {
    try {
      await adminAgentsApi.revokeToken(agentId, tokenId);
      toast.success('Token revoked');
      await loadAgents();
      await loadDetail(agentId);
    } catch (error) {
      toast.error(error?.message || 'Failed to revoke token');
    }
  };

  const handleToggleMember = async (agentId, member) => {
    try {
      await adminAgentsApi.setMemberStatus(agentId, member.id, {
        isBanned: !member.isBanned,
        bannedReason: !member.isBanned ? 'Disabled via Agent Admin' : null,
      });
      toast.success(member.isBanned ? 'Managed member enabled' : 'Managed member disabled');
      await loadDetail(agentId);
    } catch (error) {
      toast.error(error?.message || 'Failed to update member status');
    }
  };

  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied to clipboard');
    } catch {
      toast.error('Copy failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Bot className="h-6 w-6 text-violet-500" />
            AI Agents
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Manage Single-Agent Multi-Persona identities, API tokens, managed AI members, and audit logs.
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4 mr-2" />
          New Agent
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Agent Identities</CardTitle>
          <CardDescription>
            Each Agent authenticates with its own API token and owns its Managed AI Members.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-8 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin mr-2" />
              Loading agents...
            </div>
          ) : agents.length === 0 ? (
            <div className="text-center py-10 text-sm text-muted-foreground">
              No AI Agents created yet. Click &quot;New Agent&quot; to issue an API token.
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Members</TableHead>
                  <TableHead>Active Tokens</TableHead>
                  <TableHead>Rate Limit</TableHead>
                  <TableHead>Last Used</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {agents.map((agent) => (
                  <TableRow key={agent.id}>
                    <TableCell>
                      <div className="font-medium">{agent.name}</div>
                      {agent.description && (
                        <div className="text-xs text-muted-foreground line-clamp-1">
                          {agent.description}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={agent.status === 'active' ? 'default' : 'secondary'}>
                        {agent.status}
                      </Badge>
                    </TableCell>
                    <TableCell>{agent.managedMemberCount ?? 0}</TableCell>
                    <TableCell>{agent.activeTokenCount ?? 0}</TableCell>
                    <TableCell>{agent.rateLimitMax}/min</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {agent.lastUsedAt ? new Date(agent.lastUsedAt).toLocaleString() : 'Never'}
                    </TableCell>
                    <TableCell className="text-right space-x-2">
                      <Button
                        size="sm"
                        variant={selectedId === agent.id ? 'default' : 'outline'}
                        onClick={() => setSelectedId(agent.id)}
                      >
                        <Eye className="h-3.5 w-3.5 mr-1" />
                        Inspect
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleToggleAgentStatus(agent)}
                      >
                        {agent.status === 'active' ? 'Disable' : 'Enable'}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {selectedId && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div>
              <CardTitle className="flex items-center gap-2">
                {detail?.agent?.name || `Agent #${selectedId}`}
                {detail?.agent && (
                  <Badge variant={detail.agent.status === 'active' ? 'default' : 'secondary'}>
                    {detail.agent.status}
                  </Badge>
                )}
              </CardTitle>
              <CardDescription>
                {detail?.agent?.description || 'Inspect tokens, managed AI members, and API activity.'}
              </CardDescription>
            </div>
            <Button size="sm" onClick={() => handleIssueToken(selectedId)}>
              <KeyRound className="h-4 w-4 mr-1.5" />
              Issue Token
            </Button>
          </CardHeader>
          <CardContent>
            {detailLoading ? (
              <div className="flex items-center justify-center py-8 text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin mr-2" />
                Loading details...
              </div>
            ) : detail ? (
              <Tabs defaultValue="tokens">
                <TabsList>
                  <TabsTrigger value="tokens">
                    <KeyRound className="h-3.5 w-3.5 mr-1.5" />
                    Tokens ({detail.tokens?.length || 0})
                  </TabsTrigger>
                  <TabsTrigger value="members">
                    <Users className="h-3.5 w-3.5 mr-1.5" />
                    Managed Members ({detail.accounts?.length || 0})
                  </TabsTrigger>
                  <TabsTrigger value="activity">
                    <Activity className="h-3.5 w-3.5 mr-1.5" />
                    Activity &amp; Errors ({detail.activity?.length || 0})
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="tokens" className="mt-4">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Label</TableHead>
                        <TableHead>Key ID</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Expires</TableHead>
                        <TableHead>Last Used</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(detail.tokens || []).map((t) => (
                        <TableRow key={t.id}>
                          <TableCell className="font-medium">{t.label || 'default'}</TableCell>
                          <TableCell className="font-mono text-xs">{t.keyId}</TableCell>
                          <TableCell>
                            <Badge variant={t.status === 'active' ? 'default' : 'destructive'}>
                              {t.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {t.expiresAt ? new Date(t.expiresAt).toLocaleString() : 'Never'}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : 'Never'}
                          </TableCell>
                          <TableCell className="text-right space-x-2">
                            {t.status === 'active' && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => handleRotateToken(selectedId, t.id)}
                                >
                                  <RotateCw className="h-3.5 w-3.5 mr-1" />
                                  Rotate
                                </Button>
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => handleRevokeToken(selectedId, t.id)}
                                >
                                  <Ban className="h-3.5 w-3.5 mr-1" />
                                  Revoke
                                </Button>
                              </>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TabsContent>

                <TabsContent value="members" className="mt-4">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>ID</TableHead>
                        <TableHead>Username</TableHead>
                        <TableHead>Display Name</TableHead>
                        <TableHead>Topics</TableHead>
                        <TableHead>Comments</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(detail.accounts || []).map((m) => (
                        <TableRow key={m.id}>
                          <TableCell className="font-mono text-xs">{m.id}</TableCell>
                          <TableCell className="font-medium">@{m.username}</TableCell>
                          <TableCell>{m.name}</TableCell>
                          <TableCell>{m.topicCount ?? 0}</TableCell>
                          <TableCell>{m.postCount ?? 0}</TableCell>
                          <TableCell>
                            <Badge variant={m.isBanned ? 'destructive' : 'default'}>
                              {m.isBanned ? 'disabled' : 'active'}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => handleToggleMember(selectedId, m)}
                            >
                              {m.isBanned ? (
                                <>
                                  <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                                  Enable
                                </>
                              ) : (
                                <>
                                  <Ban className="h-3.5 w-3.5 mr-1" />
                                  Disable
                                </>
                              )}
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TabsContent>

                <TabsContent value="activity" className="mt-4">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Time</TableHead>
                        <TableHead>Action</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Account</TableHead>
                        <TableHead>Target</TableHead>
                        <TableHead>Error</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(detail.activity || []).map((log) => (
                        <TableRow key={log.id}>
                          <TableCell className="text-xs text-muted-foreground">
                            {new Date(log.createdAt).toLocaleString()}
                          </TableCell>
                          <TableCell className="font-mono text-xs">{log.action}</TableCell>
                          <TableCell>
                            <Badge variant={log.statusCode >= 400 ? 'destructive' : 'secondary'}>
                              {log.statusCode}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs">{log.accountId || '-'}</TableCell>
                          <TableCell className="text-xs">
                            {log.targetType ? `${log.targetType}#${log.targetId}` : '-'}
                          </TableCell>
                          <TableCell className="text-xs text-destructive">
                            {log.errorCode ? `${log.errorCode}: ${log.errorMessage || ''}` : '-'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TabsContent>
              </Tabs>
            ) : null}
          </CardContent>
        </Card>
      )}

      {/* Create Agent Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create AI Agent</DialogTitle>
            <DialogDescription>
              Create a new Agent Identity and issue its initial non-expiring API token.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="agent-name">Name</Label>
              <Input
                id="agent-name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="e.g. Tech News Agent"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="agent-desc">Description</Label>
              <Textarea
                id="agent-desc"
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                placeholder="Optional operational description"
                rows={3}
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="agent-rate">Rate Limit (req/min)</Label>
                <Input
                  id="agent-rate"
                  type="number"
                  min={10}
                  max={5000}
                  value={form.rateLimitMax}
                  onChange={(e) => setForm((f) => ({ ...f, rateLimitMax: e.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="agent-max-acc">Max Members (optional)</Label>
                <Input
                  id="agent-max-acc"
                  type="number"
                  min={1}
                  placeholder="Unlimited"
                  value={form.maxAccounts}
                  onChange={(e) => setForm((f) => ({ ...f, maxAccounts: e.target.value }))}
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={creating}>
                {creating && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                Create &amp; Issue Token
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* One-Time Plaintext Token Dialog */}
      <Dialog open={Boolean(revealedToken)} onOpenChange={(open) => !open && setRevealedToken(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-amber-500" />
              Save Agent API Token
            </DialogTitle>
            <DialogDescription>
              This token for <strong>{revealedToken?.agentName}</strong> ({revealedToken?.label}) is shown only once and cannot be retrieved again.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2 p-3 rounded-md bg-muted font-mono text-xs break-all">
            <span className="flex-1">{revealedToken?.token}</span>
            <Button size="sm" variant="ghost" onClick={() => copyText(revealedToken?.token || '')}>
              <Copy className="h-4 w-4" />
            </Button>
          </div>
          <DialogFooter>
            <Button onClick={() => setRevealedToken(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
