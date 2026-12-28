import { useRef, useState } from 'react';
import { Check, FileText, Trash2, Upload, X } from 'lucide-react';
import type { ProfileVault, StagedFile } from '../../shared/types';

interface ProfileVaultDrawerProps {
  profile: ProfileVault;
  onSave: (next: ProfileVault) => Promise<void>;
  onClose: () => void;
}

const MAX_FILE_BYTES = 4 * 1024 * 1024; // 4 MB safe chrome.storage.local cap

export function ProfileVaultDrawer({
  profile,
  onSave,
  onClose,
}: ProfileVaultDrawerProps) {
  const [draft, setDraft] = useState<ProfileVault>(profile);
  const [savedNotice, setSavedNotice] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const setField = <K extends keyof ProfileVault>(key: K, value: ProfileVault[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setSavedNotice(false);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFileError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setFileError('File exceeds 4 MB limit for local storage.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64Data = result.includes(',') ? result.split(',')[1] : result;
      const staged: StagedFile = {
        key: 'resume',
        name: file.name,
        mimeType: file.type || 'application/pdf',
        sizeBytes: file.size,
        base64Data,
        updatedAt: Date.now(),
      };
      setField('resumeFile', staged);
    };
    reader.onerror = () => {
      setFileError('Could not read selected file.');
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSave(draft);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-40 bg-surface-elevated flex flex-col shadow-drawer">
      <div className="h-[52px] shrink-0 px-3.5 border-b border-border-hairline flex items-center justify-between">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.07em] text-ink-secondary">
            Local Storage Only
          </p>
          <h2 className="text-[14px] font-semibold text-ink-primary leading-tight">
            Profile Vault
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Profile Vault"
          className="w-7 h-7 rounded-sm border border-border-hairline flex items-center justify-center text-ink-secondary hover:text-ink-primary hover:border-border-strong"
        >
          <X className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>

      <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-3.5 space-y-3">
        <p className="text-[12px] text-ink-secondary leading-[1.45]">
          Saved locally on this device for accurate form autofill without fabricating details.
        </p>

        <div className="grid grid-cols-1 gap-2.5">
          <VaultInput
            label="Full Name"
            value={draft.fullName}
            onChange={(v) => setField('fullName', v)}
            placeholder="Jane Doe"
          />
          <VaultInput
            label="Email"
            type="email"
            value={draft.email}
            onChange={(v) => setField('email', v)}
            placeholder="jane@example.com"
          />
          <VaultInput
            label="Phone"
            value={draft.phone}
            onChange={(v) => setField('phone', v)}
            placeholder="+1 555 010 9988"
          />
          <VaultInput
            label="Location"
            value={draft.location}
            onChange={(v) => setField('location', v)}
            placeholder="San Francisco, CA"
          />
          <VaultInput
            label="LinkedIn URL"
            value={draft.linkedinUrl}
            onChange={(v) => setField('linkedinUrl', v)}
            placeholder="https://linkedin.com/in/janedoe"
          />
          <VaultInput
            label="Portfolio / GitHub URL"
            value={draft.portfolioUrl}
            onChange={(v) => setField('portfolioUrl', v)}
            placeholder="https://github.com/janedoe"
          />
          <div className="grid grid-cols-2 gap-2">
            <VaultInput
              label="Years Exp"
              value={draft.yearsOfExperience}
              onChange={(v) => setField('yearsOfExperience', v)}
              placeholder="5"
            />
            <VaultInput
              label="Work Auth"
              value={draft.workAuthorization}
              onChange={(v) => setField('workAuthorization', v)}
              placeholder="US Authorized"
            />
          </div>

          <div>
            <label className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1">
              Short Bio
            </label>
            <textarea
              rows={2}
              value={draft.shortBio}
              onChange={(e) => setField('shortBio', e.target.value)}
              placeholder="Senior Frontend Engineer specializing in TypeScript and React."
              className="w-full text-[12px] bg-canvas text-ink-primary placeholder:text-ink-tertiary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5"
            />
          </div>

          <div>
            <label className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1">
              Recurring Q&amp;A Notes
            </label>
            <textarea
              rows={2}
              value={draft.customNotes}
              onChange={(e) => setField('customNotes', e.target.value)}
              placeholder="Notice period: 2 weeks. Open to remote/hybrid."
              className="w-full text-[12px] bg-canvas text-ink-primary placeholder:text-ink-tertiary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5"
            />
          </div>

          <div className="border-t border-border-hairline pt-2.5">
            <label className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1.5">
              Resume File Stager (PDF / DOCX)
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.doc,.docx,application/pdf"
              onChange={handleFileSelect}
              className="hidden"
            />

            {draft.resumeFile ? (
              <div className="bg-surface-muted border border-border-hairline rounded-sm px-2.5 py-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText
                    className="w-4 h-4 text-accent-primary shrink-0"
                    strokeWidth={1.5}
                  />
                  <div className="min-w-0">
                    <p className="text-[12px] font-medium text-ink-primary truncate">
                      {draft.resumeFile.name}
                    </p>
                    <p className="font-mono text-[10.5px] text-ink-secondary tabular-nums">
                      {Math.max(1, Math.round(draft.resumeFile.sizeBytes / 1024))} KB
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setField('resumeFile', undefined)}
                  aria-label="Remove staged resume"
                  className="p-1 text-ink-secondary hover:text-status-danger"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full py-2.5 px-3 border border-dashed border-border-strong rounded-sm bg-canvas hover:bg-surface-muted text-[12px] font-medium text-ink-secondary hover:text-ink-primary flex items-center justify-center gap-2 transition-colors"
              >
                <Upload className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Stage Resume File</span>
              </button>
            )}

            {fileError && (
              <p className="text-[11.5px] text-status-danger mt-1">{fileError}</p>
            )}
          </div>
        </div>

        <div className="pt-2">
          <button
            type="submit"
            className="w-full h-9 rounded-md bg-accent-primary hover:bg-accent-hover text-ink-onAccent font-medium text-[12.5px] flex items-center justify-center gap-1.5 transition-colors"
          >
            {savedNotice ? (
              <>
                <Check className="w-4 h-4" strokeWidth={1.75} />
                <span>Saved Locally</span>
              </>
            ) : (
              <span>Save Profile Vault</span>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}

function VaultInput({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
}: {
  label: string;
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  type?: string;
}) {
  return (
    <div>
      <label className="block text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-secondary mb-1">
        {label}
      </label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full text-[12px] bg-canvas text-ink-primary placeholder:text-ink-tertiary border border-border-hairline focus:border-border-strong focus:outline-none rounded-sm px-2.5 py-1.5"
      />
    </div>
  );
}
