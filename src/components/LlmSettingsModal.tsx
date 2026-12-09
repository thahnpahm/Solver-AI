import React, { useState } from 'react';
import {
  Check,
  ClipboardPaste,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  ApiKeyEntry,
  getEnabledKeys,
  LLM_PROVIDER_PRESETS,
  LLMConfig,
  LLMProviderId,
  LLMRoutingMode,
  normalizeLLMConfig,
  parseBulkApiKeys,
  testAllLLMKeys,
  testSingleApiKey,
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
  const [draft, setDraft] = useState<LLMConfig>(() => normalizeLLMConfig(config));
  const [showKey, setShowKey] = useState(false);
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [testing, setTesting] = useState(false);
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [keyTestStatus, setKeyTestStatus] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});

  const preset = LLM_PROVIDER_PRESETS[draft.provider];
  const enabledCount = getEnabledKeys(draft).length;
  const hasCooldowns = draft.apiKeys.some(
    (k) => Boolean(k.lastError) || (typeof k.cooldownUntil === 'number' && k.cooldownUntil > Date.now())
  );

  const handleSelectProvider = (id: LLMProviderId) => {
    if (id === draft.provider) return;
    const nextPreset = LLM_PROVIDER_PRESETS[id];
    setDraft((prev) => {
      const pools = {
        ...(prev.providerKeyPools ?? {}),
        [prev.provider]: prev.apiKeys.map((k) => ({ ...k })),
      };
      const existingNext = pools[id];
      const nextKeys: ApiKeyEntry[] =
        existingNext && existingNext.length > 0
          ? existingNext.map((k) => ({ ...k }))
          : [
              {
                id: `key_1_${Date.now().toString(36)}`,
                label: 'Key #1',
                key: '',
                enabled: true,
              },
            ];
      return normalizeLLMConfig({
        ...prev,
        provider: id,
        apiKeys: nextKeys,
        providerKeyPools: pools,
        activeKeyIndex: 0,
        model: nextPreset.defaultModel,
        baseUrl: nextPreset.baseUrl,
      });
    });
    setTestResult(null);
    setKeyTestStatus({});
    setShowBulkPaste(false);
  };

  const handleAddKeyRow = () => {
    setDraft((prev) => {
      const nextNum = prev.apiKeys.length + 1;
      const newEntry: ApiKeyEntry = {
        id: `key_${nextNum}_${Math.random().toString(36).slice(2, 7)}`,
        label: `Key #${nextNum}`,
        key: '',
        enabled: true,
      };
      return {
        ...prev,
        apiKeys: [...prev.apiKeys, newEntry],
      };
    });
    setTestResult(null);
  };

  const handleApplyBulkPaste = () => {
    const isSingleEmptyPlaceholder =
      draft.apiKeys.length === 1 && draft.apiKeys[0].key.trim().length === 0;
    const baseList = isSingleEmptyPlaceholder ? [] : draft.apiKeys;
    const parsed = parseBulkApiKeys(bulkText, baseList.length);
    if (parsed.length === 0) return;

    const existingSet = new Set(baseList.map((k) => k.key.trim()).filter(Boolean));
    const uniqueNew = parsed.filter((p) => !existingSet.has(p.key.trim()));
    const merged = [...baseList, ...uniqueNew];

    setDraft((prev) =>
      normalizeLLMConfig({
        ...prev,
        apiKeys: merged.length > 0 ? merged : prev.apiKeys,
        activeKeyIndex: isSingleEmptyPlaceholder ? 0 : prev.activeKeyIndex,
      })
    );
    setBulkText('');
    setShowBulkPaste(false);
    setTestResult(null);
  };

  const handleUpdateKeyEntry = (idx: number, patch: Partial<ApiKeyEntry>) => {
    setDraft((prev) => {
      const nextKeys = prev.apiKeys.map((item, i) =>
        i === idx
          ? {
              ...item,
              ...patch,
              ...(patch.key !== undefined ? { cooldownUntil: undefined, lastError: undefined } : {}),
            }
          : item
      );
      return normalizeLLMConfig({ ...prev, apiKeys: nextKeys });
    });
    setTestResult(null);
  };

  const handleRemoveKeyEntry = (idx: number) => {
    setDraft((prev) => {
      if (prev.apiKeys.length <= 1) {
        return normalizeLLMConfig({
          ...prev,
          apiKey: '',
          activeKeyIndex: 0,
          apiKeys: [
            {
              id: `key_1_${Date.now().toString(36)}`,
              label: 'Key #1',
              key: '',
              enabled: true,
            },
          ],
        });
      }
      const nextKeys = prev.apiKeys.filter((_, i) => i !== idx);
      let nextActive = prev.activeKeyIndex;
      if (idx < nextActive) nextActive--;
      if (nextActive >= nextKeys.length) nextActive = Math.max(0, nextKeys.length - 1);
      return normalizeLLMConfig({
        ...prev,
        activeKeyIndex: nextActive,
        apiKeys: nextKeys,
      });
    });
    setTestResult(null);
  };

  const handleClearCooldowns = () => {
    setDraft((prev) => ({
      ...prev,
      apiKeys: prev.apiKeys.map((k) => ({
        ...k,
        cooldownUntil: undefined,
        lastError: undefined,
      })),
    }));
    setKeyTestStatus({});
    setTestResult(null);
  };

  const handleTestSingle = async (entry: ApiKeyEntry, idx: number) => {
    setTestingKeyId(entry.id);
    const res = await testSingleApiKey(draft, entry.key, lang);
    setKeyTestStatus((prev) => ({ ...prev, [entry.id]: res }));
    if (res.ok) {
      handleUpdateKeyEntry(idx, { cooldownUntil: undefined, lastError: undefined });
    } else {
      handleUpdateKeyEntry(idx, { lastError: res.message.slice(0, 48) });
    }
    setTestingKeyId(null);
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    const normalized = normalizeLLMConfig(draft);
    const res = await testAllLLMKeys(normalized, lang);
    const nextStatusMap: Record<string, { ok: boolean; message: string }> = {};
    for (const item of res.results) {
      nextStatusMap[item.id] = { ok: item.ok, message: item.message };
    }
    setKeyTestStatus(nextStatusMap);
    setTestResult({ ok: res.ok, message: res.message });
    setTesting(false);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(normalizeLLMConfig(draft));
    onClose();
  };

  const keyPlaceholder =
    draft.provider === 'gemini'
      ? 'AIzaSy...'
      : draft.provider === 'groq'
      ? 'gsk_...'
      : 'sk-...';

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

          {/* Multi-API Key Pool */}
          {preset.requiresKey && (
            <div className="field-group">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                }}
              >
                <label className="field-label">
                  {lang === 'vi'
                    ? `Danh sách API Key (${enabledCount} key sẵn sàng)`
                    : `API Key Pool (${enabledCount} ready)`}
                </label>
                <div className="btn-row">
                  <button type="button" className="btn btn-sm" onClick={handleAddKeyRow}>
                    <Plus size={13} />
                    {lang === 'vi' ? 'Thêm Key' : 'Add Key'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowBulkPaste((v) => !v)}
                  >
                    <ClipboardPaste size={13} />
                    {lang === 'vi' ? 'Dán nhiều key' : 'Bulk Paste'}
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setShowKey((v) => !v)}
                    title={showKey ? (lang === 'vi' ? 'Ẩn key' : 'Hide keys') : (lang === 'vi' ? 'Hiện key' : 'Show keys')}
                    aria-label={showKey ? 'Hide API Keys' : 'Show API Keys'}
                  >
                    {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>

              {showBulkPaste && (
                <div className="bulk-paste-box">
                  <textarea
                    rows={3}
                    className="field-input mono"
                    placeholder={
                      lang === 'vi'
                        ? 'Dán nhiều API Key (mỗi dòng 1 key hoặc cách nhau bằng dấu phẩy)...'
                        : 'Paste multiple API Keys (one per line or comma-separated)...'
                    }
                    value={bulkText}
                    onChange={(e) => setBulkText(e.target.value)}
                  />
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'flex-end',
                      gap: '0.4rem',
                      marginTop: '0.4rem',
                    }}
                  >
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setShowBulkPaste(false)}
                    >
                      {lang === 'vi' ? 'Đóng' : 'Close'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleApplyBulkPaste}
                    >
                      {lang === 'vi' ? 'Thêm tất cả' : 'Add All'}
                    </button>
                  </div>
                </div>
              )}

              <div className="key-pool-list">
                {draft.apiKeys.map((entry, idx) => {
                  const isActive = idx === draft.activeKeyIndex;
                  const tested = keyTestStatus[entry.id];
                  const inCooldown =
                    typeof entry.cooldownUntil === 'number' && entry.cooldownUntil > Date.now();
                  return (
                    <div
                      key={entry.id}
                      className={`key-pool-row ${isActive ? 'is-active' : ''} ${
                        !entry.enabled ? 'is-disabled' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className={`key-active-btn ${isActive ? 'active' : ''}`}
                        title={
                          lang === 'vi'
                            ? 'Chọn làm key ưu tiên hiện tại'
                            : 'Set as active priority key'
                        }
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            activeKeyIndex: idx,
                            apiKeys: prev.apiKeys.map((k, i) =>
                              i === idx ? { ...k, enabled: true } : k
                            ),
                          }))
                        }
                      >
                        {isActive ? '●' : '○'}
                      </button>

                      <input
                        type="text"
                        className="field-input key-label-input"
                        value={entry.label}
                        aria-label={`Label for ${entry.label}`}
                        onChange={(e) => handleUpdateKeyEntry(idx, { label: e.target.value })}
                      />

                      <input
                        type={showKey ? 'text' : 'password'}
                        className="field-input mono key-secret-input"
                        placeholder={keyPlaceholder}
                        aria-label={`Secret for ${entry.label}`}
                        value={entry.key}
                        onChange={(e) => handleUpdateKeyEntry(idx, { key: e.target.value })}
                      />

                      {tested ? (
                        <span
                          className={`key-status-pill ${tested.ok ? 'ok' : 'err'}`}
                          title={tested.message}
                        >
                          {tested.ok ? 'OK' : lang === 'vi' ? 'Lỗi' : 'Err'}
                        </span>
                      ) : inCooldown || entry.lastError ? (
                        <span
                          className="key-status-pill warn"
                          title={entry.lastError ?? 'Rate limited'}
                        >
                          {entry.lastError ?? '429'}
                        </span>
                      ) : isActive && entry.key.trim() ? (
                        <span className="key-status-pill active-tag">
                          {lang === 'vi' ? 'Đang dùng' : 'Active'}
                        </span>
                      ) : null}

                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ padding: '0.28rem 0.48rem' }}
                        disabled={testingKeyId === entry.id || !entry.key.trim()}
                        onClick={() => void handleTestSingle(entry, idx)}
                        title={lang === 'vi' ? 'Kiểm tra riêng key này' : 'Test this key'}
                      >
                        {testingKeyId === entry.id ? (
                          <Loader2 size={12} className="spin-icon" />
                        ) : (
                          'Test'
                        )}
                      </button>

                      <input
                        type="checkbox"
                        checked={entry.enabled}
                        title={lang === 'vi' ? 'Bật/tắt key này khi xoay vòng' : 'Enable key in rotation'}
                        onChange={(e) => handleUpdateKeyEntry(idx, { enabled: e.target.checked })}
                      />

                      <button
                        type="button"
                        className="icon-clear-btn"
                        onClick={() => handleRemoveKeyEntry(idx)}
                        title={lang === 'vi' ? 'Xóa key' : 'Remove key'}
                        aria-label={`Delete ${entry.label}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                  marginTop: '0.15rem',
                }}
              >
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={draft.autoRotateOnLimit}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, autoRotateOnLimit: e.target.checked }))
                    }
                  />
                  <span>
                    {lang === 'vi'
                      ? 'Tự động đổi sang key tiếp theo khi hết lượt gọi / hết token (429, quota, credit)'
                      : 'Auto-switch to next key on rate limit, quota, or token exhaustion'}
                  </span>
                </label>

                {hasCooldowns && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={handleClearCooldowns}
                  >
                    <RefreshCw size={12} />
                    {lang === 'vi' ? 'Xóa trạng thái giới hạn' : 'Reset Limits'}
                  </button>
                )}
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
              ? 'Bảo mật: Toàn bộ API Key chỉ lưu trực tiếp trong localStorage trình duyệt của bạn, không gửi qua server trung gian.'
              : 'Privacy: All API Keys are stored strictly in browser localStorage and never sent to any intermediate server.'}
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
            {lang === 'vi'
              ? enabledCount > 1
                ? `Kiểm tra ${enabledCount} key`
                : 'Kiểm tra kết nối'
              : enabledCount > 1
              ? `Test ${enabledCount} keys`
              : 'Test Connection'}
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
