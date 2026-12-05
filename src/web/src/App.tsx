import { RefreshCw } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { DemoTour } from './components/DemoTour';
import { TraceDrawer } from './components/TraceDrawer';
import { Button, Pill, Spinner, ToastHost } from './components/ui';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { AskPage, AskPageActions } from './pages/AskPage';
import { AssetsPage } from './pages/AssetsPage';
import { EvalPage } from './pages/EvalPage';
import { AppProvider, useApp, type Page } from './store/app';

const HEADERS: Record<Page, { title: string; hint: string }> = {
  ask: {
    title: '知识问答',
    hint: '只基于当前身份可见的生效规则作答；缺口与权限边界都会明说。',
  },
  approvals: {
    title: '待办审批',
    hint: '群聊变更与成员纠错在这里由对应 Owner 裁决；每次写入都留轨迹。',
  },
  assets: {
    title: '知识资产',
    hint: '按作用域与生命周期查看规则本身；受限项目只露出名称与负责人。',
  },
  eval: {
    title: '评测对照',
    hint: 'v2.2 封存实测证据；不重跑模型，不做二次修饰。',
  },
};

function BootScreen() {
  const { bootError, retryBoot, users } = useApp();
  return (
    <div className="grid h-full place-items-center bg-frame px-6">
      <div className="w-[440px] max-w-full rounded-[14px] border border-line bg-surface px-6 py-6">
        <div className="flex items-center gap-2.5">
          <div className="grid size-7 place-items-center rounded-[8px] bg-cta text-[13px] font-semibold text-white">知</div>
          <div>
            <div className="text-[14px] font-semibold text-ink">团队知识工作台</div>
            <div className="text-[11.5px] text-muted">多项目知识问答 Agent Harness</div>
          </div>
        </div>
        {bootError ? (
          <div className="mt-4">
            <div className="text-[12.5px] font-medium text-ink">未能连接本地服务</div>
            <p className="mt-1 text-[12px] leading-[18px] text-ink-2">{bootError}</p>
            <p className="mt-2 rounded-lg border border-line bg-canvas px-2.5 py-2 font-mono text-[11px] text-muted">
              pnpm dev:server　或　pnpm start
            </p>
            <div className="mt-3 flex justify-end">
              <Button variant="primary" onClick={retryBoot}>
                <RefreshCw size={12} strokeWidth={1.75} />
                重试连接
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-4 flex items-center gap-2 text-[12.5px] text-muted">
            <Spinner />
            {users.length > 0 ? '正在切换身份并重算权限…' : '正在连接本地 Harness…'}
          </div>
        )}
      </div>
    </div>
  );
}

function Shell() {
  const { ready, page, health } = useApp();
  if (!ready) return <BootScreen />;
  const header = HEADERS[page];
  return (
    <div className="flex h-full text-ink">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col py-2 pr-2">
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-line bg-canvas">
          <header className="flex h-[50px] shrink-0 items-center gap-3 border-b border-line px-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink">{header.title}</h1>
                {health && (
                  <Pill tone="neutral" mono>
                    {health.system}
                  </Pill>
                )}
              </div>
              <p className="hidden truncate text-[11.5px] text-muted md:block">{header.hint}</p>
            </div>
            <div className="ml-auto flex items-center gap-1.5">
              {page === 'ask' && <AskPageActions />}
            </div>
          </header>

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {page === 'ask' && <AskPage />}
            {page !== 'ask' && (
              <div className="min-h-0 flex-1 overflow-y-auto">
                {page === 'approvals' && <ApprovalsPage />}
                {page === 'assets' && <AssetsPage />}
                {page === 'eval' && <EvalPage />}
              </div>
            )}
          </div>
        </main>
      </div>
      <TraceDrawer />
      <DemoTour />
      <ToastHost />
    </div>
  );
}

export function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
