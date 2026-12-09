import React, { useEffect, useMemo, useState } from 'react';
import { CheckSquare, Cpu, Layers, Moon, Sparkles, Sun } from 'lucide-react';
import { ProblemSpec } from './types';
import { CHAPTER_68_PROBLEMS } from './chapters/chapter68';
import { CHAPTER_69_PROBLEMS } from './chapters/chapter69';
import { CHAPTER_70_PROBLEMS } from './chapters/chapter70';
import { CHAPTER_71_PROBLEMS } from './chapters/chapter71';
import { ProblemWorkbench } from './components/ProblemWorkbench';
import { AgentChatAndBuilder } from './components/AgentChatAndBuilder';
import { TestSuiteView } from './components/TestSuiteView';
import { LlmSettingsModal } from './components/LlmSettingsModal';
import {
  getEnabledKeys,
  isLLMConfigured,
  LLMConfig,
  loadLLMConfig,
  saveLLMConfig,
} from './engine/llmFormulator';
import { FadeIn, useHighlightBounds } from './components/Motion';

type ActiveTab = 'agent' | 'workbench' | 'testsuite';
type ThemeMode = 'light' | 'dark';

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem('solver_ai_theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage restrictions in sandboxed iframes
  }
  return 'light';
}

export const App: React.FC = () => {
  const allProblems = useMemo<ProblemSpec[]>(
    () => [
      ...CHAPTER_68_PROBLEMS,
      ...CHAPTER_69_PROBLEMS,
      ...CHAPTER_70_PROBLEMS,
      ...CHAPTER_71_PROBLEMS,
    ],
    []
  );

  const [activeTab, setActiveTab] = useState<ActiveTab>('agent');
  const [selectedProblemId, setSelectedProblemId] = useState<string>(
    () => allProblems[0]?.id ?? 'ch68-ex1'
  );
  const [lang, setLang] = useState<'vi' | 'en'>('vi');
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [llmConfig, setLlmConfig] = useState<LLMConfig>(loadLLMConfig);
  const [llmModalOpen, setLlmModalOpen] = useState(false);

  const llmActive = isLLMConfigured(llmConfig);
  const enabledKeyCount = getEnabledKeys(llmConfig).length;

  const handleUpdateLlmConfig = (next: LLMConfig) => {
    setLlmConfig(next);
    saveLLMConfig(next);
  };

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem('solver_ai_theme', theme);
    } catch {
      // Ignore storage restrictions in sandboxed iframes
    }
  }, [theme]);

  const {
    containerRef: tabsRef,
    bounds: tabBounds,
    onPointerLeave: onTabsLeave,
    getItemProps: getTabHoverProps,
  } = useHighlightBounds(activeTab, [lang, theme]);

  const handleJumpToProblem = (problemId: string) => {
    setSelectedProblemId(problemId);
    setActiveTab('workbench');
  };

  return (
    <div className="app-shell">
      <header className="top-header">
        <div className="header-inner">
          <div className="brand-group">
            <span className="brand-mark" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                <polygon
                  points="5,19 5,10 12,6 19,11 17,19"
                  fill="currentColor"
                  fillOpacity="0.14"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                <circle cx="12" cy="6" r="2.75" fill="#22c55e" />
              </svg>
            </span>
            <h1 className="brand-title">SolverAI</h1>
          </div>

          <div className="header-right">
            <nav
              className="nav-tabs"
              aria-label="Main Tabs"
              ref={tabsRef as React.RefObject<HTMLElement>}
              onPointerLeave={onTabsLeave}
            >
              {tabBounds && (
                <span
                  className="tab-indicator"
                  style={{
                    transform: `translate3d(${tabBounds.left}px, ${tabBounds.top}px, 0)`,
                    width: tabBounds.width,
                    height: tabBounds.height,
                  }}
                />
              )}
              <button
                type="button"
                data-active={activeTab === 'agent'}
                className={`nav-tab ${activeTab === 'agent' ? 'active' : ''}`}
                onClick={() => setActiveTab('agent')}
                {...getTabHoverProps('agent')}
              >
                <Sparkles size={14} />
                {lang === 'vi' ? 'Giải toán' : 'Solve'}
              </button>
              <button
                type="button"
                data-active={activeTab === 'workbench'}
                className={`nav-tab ${activeTab === 'workbench' ? 'active' : ''}`}
                onClick={() => setActiveTab('workbench')}
                {...getTabHoverProps('workbench')}
              >
                <Layers size={14} />
                {lang === 'vi' ? `Thư viện (${allProblems.length})` : `Library (${allProblems.length})`}
              </button>
              <button
                type="button"
                data-active={activeTab === 'testsuite'}
                className={`nav-tab ${activeTab === 'testsuite' ? 'active' : ''}`}
                onClick={() => setActiveTab('testsuite')}
                {...getTabHoverProps('testsuite')}
              >
                <CheckSquare size={14} />
                {lang === 'vi' ? 'Kiểm thử' : 'Tests'}
              </button>
            </nav>

            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setLlmModalOpen(true)}
              title={
                lang === 'vi'
                  ? `Cấu hình AI LLM (${enabledKeyCount} key đang bật)`
                  : `Configure AI LLM (${enabledKeyCount} keys enabled)`
              }
            >
              <span className={`dot ${llmActive ? 'dot-ok' : 'dot-muted'}`} />
              <Cpu size={13} />
              {enabledKeyCount > 1 ? `AI LLM · ${enabledKeyCount} keys` : 'AI LLM'}
            </button>

            <button
              type="button"
              className="icon-btn"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              title={
                theme === 'light'
                  ? lang === 'vi'
                    ? 'Chuyển sang giao diện Tối'
                    : 'Switch to Dark Mode'
                  : lang === 'vi'
                  ? 'Chuyển sang giao diện Sáng'
                  : 'Switch to Light Mode'
              }
              aria-label="Toggle Theme"
            >
              {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
            </button>

            <div className="lang-switch">
              <button
                type="button"
                className={`lang-btn ${lang === 'vi' ? 'active' : ''}`}
                onClick={() => setLang('vi')}
              >
                VI
              </button>
              <button
                type="button"
                className={`lang-btn ${lang === 'en' ? 'active' : ''}`}
                onClick={() => setLang('en')}
              >
                EN
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className={`main-content ${activeTab === 'workbench' ? 'shell-bleed' : ''}`}>
        <FadeIn triggerKey={activeTab}>
          {activeTab === 'agent' && (
            <AgentChatAndBuilder
              problems={allProblems}
              onJumpToProblem={handleJumpToProblem}
              lang={lang}
              llmConfig={llmConfig}
              onOpenLlmSettings={() => setLlmModalOpen(true)}
              onUpdateLlmConfig={handleUpdateLlmConfig}
            />
          )}

          {activeTab === 'workbench' && (
            <ProblemWorkbench
              problems={allProblems}
              selectedProblemId={selectedProblemId}
              onSelectProblem={setSelectedProblemId}
              lang={lang}
            />
          )}

          {activeTab === 'testsuite' && (
            <TestSuiteView
              problems={allProblems}
              onJumpToProblem={handleJumpToProblem}
              lang={lang}
            />
          )}
        </FadeIn>
      </main>

      {llmModalOpen && (
        <LlmSettingsModal
          config={llmConfig}
          lang={lang}
          onSave={handleUpdateLlmConfig}
          onClose={() => setLlmModalOpen(false)}
        />
      )}
    </div>
  );
};

export default App;
