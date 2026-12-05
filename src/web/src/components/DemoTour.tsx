import { Play, RotateCcw, X } from 'lucide-react';
import { useApp } from '../store/app';
import { Button, Pill, cx } from './ui';

interface StepAction {
  label: string;
  run: () => Promise<void> | void;
}

interface TourStep {
  title: string;
  persona: string;
  body: string;
  actions: StepAction[];
}

export function DemoTour() {
  const {
    demoTourOpen,
    toggleDemoTour,
    switchPersona,
    setPage,
    setComposerSeed,
    fillPresetChat,
    canReset,
    resetWorkspace,
    resetAsGlobalOwner,
    health,
  } = useApp();
  if (!demoTourOpen) return null;
  const standalone = health?.mode === 'standalone';

  const go = async (personaId: string, page: 'ask' | 'approvals', seed?: string) => {
    await switchPersona(personaId);
    if (seed) setComposerSeed(seed);
    setPage(page);
  };

  const steps: TourStep[] = [
    {
      title: '现行口径与待确认',
      persona: '李四',
      body: '新会话问「双12审核 SLA 是多久？」，回答同时展示正式生效与群聊待确认口径。',
      actions: [{ label: '切为李四并填入', run: () => go('user_lisi', 'ask', '双12审核 SLA 是多久？') }],
    },
    {
      title: '群聊接入与待确认',
      persona: '小王',
      body: '取 /demo/presets 的群聊样例接入，再问「信息流灰度熔断阈值是多少？」。',
      actions: [
        {
          label: '切为小王并载入样例',
          run: async () => {
            await switchPersona('user_xiaowang');
            await fillPresetChat();
            setComposerSeed('信息流灰度熔断阈值是多少？');
            setPage('ask');
          },
        },
      ],
    },
    {
      title: '成员纠错不改正式规则',
      persona: '小王 → 陈明',
      body: '小王对信息流频控提交纠错；陈明打开 Owner 待办检查现行条款未被改写。',
      actions: [
        { label: '切为小王去纠错', run: () => go('user_xiaowang', 'ask', '信息流首屏频控上限是多少？') },
        { label: '切为陈明看待办', run: () => go('user_pm_chen', 'approvals') },
      ],
    },
    {
      title: 'Owner 批准生效',
      persona: '李四',
      body: '批准双12 SLA 待确认信号，新条款立即生效并异步跑回归。',
      actions: [{ label: '切为李四打开待办', run: () => go('user_lisi', 'approvals') }],
    },
    {
      title: '独立口径与权限边界',
      persona: '李四 / 小王',
      body: '李四查双12返点；小王查双12预算，应得到 ACCESS_GUIDED 而不是正文。',
      actions: [
        { label: '李四查返点', run: () => go('user_lisi', 'ask', '今年双12返点补贴上限是多少？') },
        { label: '小王查预算', run: () => go('user_xiaowang', 'ask', '双12大促单日投放预算上限是多少？') },
      ],
    },
    {
      title: '回退与审计',
      persona: '李四 → 张三',
      body: '从新生效条款一键回退，复查原 SLA，再打开批准与回退的执行依据。下一场演示前由张三重置。',
      actions: [{ label: '切为李四打开待办', run: () => go('user_lisi', 'approvals') }],
    },
  ];

  return (
    <aside
      className="fixed bottom-4 left-[232px] z-40 flex max-h-[min(62vh,560px)] w-[560px] max-w-[calc(100vw-260px)] flex-col rounded-[14px] border border-line-strong bg-surface shadow-[0_16px_48px_rgba(20,20,20,0.14)]"
      aria-label="演示导览"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3.5 py-2.5">
        <Play size={14} strokeWidth={1.75} className="text-accent" />
        <div className="text-[13px] font-semibold text-ink">演示导览</div>
        <Pill tone="neutral">{standalone ? '6 步静态体验' : '6 步本机演示'}</Pill>
        <button
          type="button"
          onClick={toggleDemoTour}
          aria-label="关闭演示导览"
          className="ml-auto grid size-7 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink"
        >
          <X size={15} strokeWidth={1.75} />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
        <ol className="flex flex-col gap-3">
          {steps.map((step, index) => (
            <li key={step.title} className="flex gap-2.5">
              <span className="mt-[1px] w-5 shrink-0 font-mono text-[10.5px] text-dim">
                {String(index + 1).padStart(2, '0')}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[12.5px] font-medium text-ink">{step.title}</span>
                  <span className="text-[11px] text-muted">{step.persona}</span>
                </div>
                <p className="mt-0.5 text-[11.5px] leading-[17px] text-muted">{step.body}</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {step.actions.map((action) => (
                    <Button key={action.label} size="sm" onClick={() => void action.run()}>
                      {action.label}
                    </Button>
                  ))}
                </div>
              </div>
            </li>
          ))}
        </ol>
      </div>

      <footer className="shrink-0 border-t border-line px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] leading-[16px] text-muted">
            {standalone
              ? '当前为浏览器独立静态体验版；完整真实大模型运行请见附带源码包与实机解说视频。'
              : '导览只做角色切换与预填，结果全部来自真实接口。'}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            {canReset ? (
              <Button size="sm" variant="danger" onClick={() => void resetWorkspace()}>
                <RotateCcw size={12} strokeWidth={1.75} />
                重置工作区
              </Button>
            ) : (
              <>
                <span className={cx('text-[11px] text-dim')}>重置需全局 Owner 张三</span>
                <Button size="sm" onClick={() => void resetAsGlobalOwner()}>
                  <RotateCcw size={12} strokeWidth={1.75} />
                  切为张三并重置
                </Button>
              </>
            )}
          </div>
        </div>
        {canReset && (
          <p className="mt-1 text-[10.5px] text-dim">重置会恢复初始种子，并清空当前会话。</p>
        )}
      </footer>
    </aside>
  );
}
