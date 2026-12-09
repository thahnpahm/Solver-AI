import React, { useState } from 'react';
import { Check, ExternalLink, Eye, EyeOff, Loader2, X, XCircle } from 'lucide-react';
import {
  LLM_PROVIDER_PRESETS,
  LLMConfig,
  LLMProviderId,
  LLMRoutingMode,
  testLLMConnection,
} from '../engine/llmFormulator';

interface LlmSettingsModalProps {
  config: LLMConfig;
  lang: 'vi' | 'en';
  onSave: (next: LLMConfig) => void;
  onClose: () => void;
}

const PROVIDERS_ORDER: LLMProviderId[] = ['gemini', 'groq', 'openrouter', 'openai', 'ollama'];

export const LlmSettingsModal: React.FC<LlmSettingsModalProps> = ({
  config,
  lang,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState<LLMConfig>({ ...config });
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const preset = LLM_PROVIDER_PRESETS[draft.provider];

  const handleSelectProvider = (id: LLMProviderId) => {
    const nextPreset = LLM_PROVIDER_PRESETS[id];
    setDraft((prev) => ({
      ...prev,
      provider: id,
      model: nextPreset.defaultModel,
      baseUrl: nextPreset.baseUrl,
    }));
    setTestResult(null);
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    const res = await testLLMConnection(draft, lang);
    setTestResult(res);
    setTesting(false);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(draft);
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="AI LLM Settings"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="modal-dialog" onSubmit={handleSave}>
        <div className="modal-header">
          <div>
            <h2 className="modal-title">
              {lang === 'vi' ? 'Cấu hình AI LLM (Đọc đề tự do)' : 'AI LLM Settings (BYOK)'}
            </h2>
            <p className="modal-subtitle">
              {lang === 'vi'
                ? 'AI LLM lập mô hình toán học, sau đó bộ giải Local MILP tính nghiệm chính xác 100%.'
                : 'LLM formulates the mathematical LP/MILP model; Local MILP solves it exactly.'}
            </p>
          </div>
          <button type="button" className="icon-clear-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {/* Provider selector */}
          <div className="field-group">
            <label className="field-label">
              {lang === 'vi' ? 'Nhà cung cấp AI' : 'AI Provider'}
            </label>
            <div className="segmented-control" style={{ flexWrap: 'wrap', width: '100%' }}>
              {PROVIDERS_ORDER.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={`seg-btn ${draft.provider === id ? 'active' : ''}`}
                  style={{ flex: '1 1 auto', justifyContent: 'center' }}
                  onClick={() => handleSelectProvider(id)}
                >
                  {LLM_PROVIDER_PRESETS[id].name}
                </button>
              ))}
            </div>
            <div className="field-hint">
              {lang === 'vi' ? preset.labelVi : preset.labelEn}
              {preset.keyUrl && (
                <>
                  {' · '}
                  <a
                    href={preset.keyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-link"
                  >
                    {lang === 'vi' ? 'Lấy API Key' : 'Get API Key'} <ExternalLink size={11} />
                  </a>
                </>
              )}
            </div>
          </div>

          {/* API Key */}
          {preset.requiresKey && (
            <div className="field-group">
              <label className="field-label" htmlFor="llm-api-key">
                API Key
              </label>
              <div className="input-with-addon">
                <input
                  id="llm-api-key"
                  type={showKey ? 'text' : 'password'}
                  className="field-input mono"
                  placeholder={
                    draft.provider === 'gemini'
                      ? 'AIzaSy...'
                      : draft.provider === 'groq'
                      ? 'gsk_...'
                      : 'sk-...'
                  }
                  value={draft.apiKey}
                  onChange={(e) => {
                    setDraft((p) => ({ ...p, apiKey: e.target.value }));
                    setTestResult(null);
                  }}
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setShowKey((v) => !v)}
                  title={showKey ? 'Hide' : 'Show'}
                >
                  {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>
          )}

          {/* Model + Base URL */}
          <div className="modal-two-cols">
            <div className="field-group">
              <label className="field-label" htmlFor="llm-model">
                Model
              </label>
              <input
                id="llm-model"
                type="text"
                list="llm-model-suggestions"
                className="field-input mono"
                value={draft.model}
                onChange={(e) => {
                  setDraft((p) => ({ ...p, model: e.target.value }));
                  setTestResult(null);
                }}
              />
              <datalist id="llm-model-suggestions">
                {preset.suggestedModels.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="llm-base-url">
                Endpoint URL
              </label>
              <input
                id="llm-base-url"
                type="text"
                className="field-input mono"
                value={draft.baseUrl}
                onChange={(e) => {
                  setDraft((p) => ({ ...p, baseUrl: e.target.value }));
                  setTestResult(null);
                }}
              />
            </div>
          </div>

          {/* Routing mode */}
          <div className="field-group">
            <label className="field-label">
              {lang === 'vi' ? 'Chế độ chạy AI' : 'Routing Mode'}
            </label>
            <div className="segmented-control" style={{ width: '100%' }}>
              {(
                [
                  {
                    id: 'auto',
                    vi: 'Tự động (0-Token khi có sẵn, LLM cho bài mới)',
                    en: 'Auto (0-Token local first, LLM fallback)',
                  },
                  {
                    id: 'always',
                    vi: 'Luôn dùng LLM',
                    en: 'Always LLM',
                  },
                  {
                    id: 'local_only',
                    vi: 'Chỉ Local',
                    en: 'Local only',
                  },
                ] as Array<{ id: LLMRoutingMode; vi: string; en: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`seg-btn ${draft.routingMode === opt.id ? 'active' : ''}`}
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => setDraft((p) => ({ ...p, routingMode: opt.id }))}
                >
                  {lang === 'vi' ? opt.vi : opt.en}
                </button>
              ))}
            </div>
          </div>

          {testResult && (
            <div
              className="info-banner"
              style={{
                borderColor: testResult.ok ? 'var(--accent-ok-border)' : 'var(--danger-border)',
                background: testResult.ok ? 'var(--accent-ok-bg)' : 'var(--danger-bg)',
                color: testResult.ok ? 'var(--accent-ok)' : 'var(--danger)',
                display: 'flex',
                alignItems: 'center',
                gap: '0.45rem',
              }}
            >
              {testResult.ok ? <Check size={14} /> : <XCircle size={14} />}
              <span>{testResult.message}</span>
            </div>
          )}

          <div className="field-hint">
            {lang === 'vi'
              ? 'Bảo mật: API Key chỉ lưu trực tiếp trong localStorage trình duyệt của bạn, không gửi qua server trung gian.'
              : 'Privacy: Your API Key is stored strictly in browser localStorage and never sent to any intermediate server.'}
          </div>
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleTest()}
            disabled={testing}
          >
            {testing && <Loader2 size={13} className="spin-icon" />}
            {lang === 'vi' ? 'Kiểm tra kết nối' : 'Test Connection'}
          </button>

          <div className="btn-row">
            <button type="button" className="btn btn-sm" onClick={onClose}>
              {lang === 'vi' ? 'Hủy' : 'Cancel'}
            </button>
            <button type="submit" className="btn btn-primary btn-sm">
              {lang === 'vi' ? 'Lưu cấu hình' : 'Save Settings'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
