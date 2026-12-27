import React, { useEffect, useState } from 'react';
import { Check, MoreVertical, Plus, Trash2, Users, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { getSavedAccounts, removeSavedAccount, type SavedAccount } from '../lib/accountSwitcher';
import { Avatar } from './BrandMark';
import { ensureSupabase } from '../lib/supabase';

interface SwitchAccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenAuthForAdd?: () => void;
}

export function SwitchAccountModal({ isOpen, onClose, onOpenAuthForAdd }: SwitchAccountModalProps) {
  const { authUser } = useAuth();
  const [accounts, setAccounts] = useState<SavedAccount[]>(getSavedAccounts);
  const [menuUid, setMenuUid] = useState<string | null>(null);
  const [switchingUid, setSwitchingUid] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setAccounts(getSavedAccounts());
      setMenuUid(null);
      setSwitchingUid(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSwitchAccount = async (acc: SavedAccount) => {
    if (acc.uid === authUser?.uid) {
      onClose();
      return;
    }
    setSwitchingUid(acc.uid);
    try {
      const supabase = await ensureSupabase();
      // If we have saved session token or if we can restore via Supabase storage/local auth
      // In Supabase js client, multi-session isn't built-in simultaneously, but if user previously logged in,
      // Supabase stores tokens in localStorage or we can prompt sign in / restore if token available.
      // Alternatively, let's trigger supabase.auth.setSession if token stored, or open login flow.
      if (acc.refreshToken) {
        const { error } = await supabase.auth.setSession({
          refresh_token: acc.refreshToken,
          access_token: acc.accessToken || '',
        });
        if (!error) {
          window.location.reload();
          return;
        }
      }
      // Fallback: if token expired or missing, trigger AuthFlow for that email
      onClose();
      if (onOpenAuthForAdd) onOpenAuthForAdd();
    } catch {
      onClose();
      if (onOpenAuthForAdd) onOpenAuthForAdd();
    } finally {
      setSwitchingUid(null);
    }
  };

  const handleRemove = (uid: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = removeSavedAccount(uid);
    setAccounts(next);
    setMenuUid(null);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-md rounded-t-3xl sm:rounded-2xl bg-white dark:bg-[#111114] border border-neutral-200 dark:border-neutral-800 p-5 space-y-4 shadow-2xl animate-in slide-in-from-bottom duration-200">
        <div className="flex items-center justify-between pb-2 border-b border-neutral-100 dark:border-neutral-800/80">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-[#C9A24B]" />
            <h3 className="font-display text-lg font-bold">Switch Account</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-neutral-100 dark:hover:bg-neutral-900 transition-colors"
          >
            <X className="w-5 h-5 text-neutral-400" />
          </button>
        </div>

        <div className="space-y-2 max-h-[320px] overflow-y-auto no-scrollbar">
          {accounts.map((acc) => {
            const isActive = acc.uid === authUser?.uid;
            const isSwitching = switchingUid === acc.uid;
            return (
              <div
                key={acc.uid}
                onClick={() => !isSwitching && handleSwitchAccount(acc)}
                className={`relative flex items-center justify-between p-3 rounded-2xl border transition-all cursor-pointer ${
                  isActive
                    ? 'border-[#C9A24B]/60 bg-[#C9A24B]/5 dark:bg-[#C9A24B]/10'
                    : 'border-neutral-200 dark:border-neutral-800/80 hover:bg-neutral-50 dark:hover:bg-neutral-900/50'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="relative shrink-0">
                    <Avatar src={acc.avatarUrl || ''} name={acc.displayName || acc.username || 'User'} size="md" />
                    {isActive && (
                      <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-emerald-500 border-2 border-white dark:border-[#111114] flex items-center justify-center">
                        <Check className="w-2.5 h-2.5 text-white stroke-[3]" />
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate text-neutral-900 dark:text-neutral-100">
                      {acc.displayName || acc.username || 'STARKAR Member'}
                    </p>
                    <p className="text-xs text-neutral-500 truncate">@{acc.username || acc.email?.split('@')[0] || 'user'}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {isSwitching ? (
                    <span className="text-xs font-semibold text-[#C9A24B] animate-pulse">Switching…</span>
                  ) : isActive ? (
                    <span className="text-xs font-semibold text-emerald-500">Active</span>
                  ) : (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenuUid(menuUid === acc.uid ? null : acc.uid);
                        }}
                        className="p-1.5 rounded-full hover:bg-neutral-200 dark:hover:bg-neutral-800 text-neutral-400 hover:text-white"
                      >
                        <MoreVertical className="w-4 h-4" />
                      </button>

                      {menuUid === acc.uid && (
                        <div className="absolute right-0 top-full mt-1 w-36 rounded-xl bg-white dark:bg-[#1a1a1f] border border-neutral-200 dark:border-neutral-800 shadow-xl py-1 z-30">
                          <button
                            type="button"
                            onClick={(e) => handleRemove(acc.uid, e)}
                            className="w-full text-left px-3.5 py-2 text-xs font-medium text-red-500 hover:bg-red-500/10 flex items-center gap-2"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Remove Account
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => {
            onClose();
            if (onOpenAuthForAdd) onOpenAuthForAdd();
          }}
          className="w-full py-3 rounded-xl border-2 border-dashed border-[#C9A24B]/50 hover:border-[#C9A24B] text-[#C9A24B] text-xs font-semibold flex items-center justify-center gap-2 transition-all hover:bg-[#C9A24B]/5"
        >
          <Plus className="w-4 h-4" />
          Add Account / Log in another account
        </button>
      </div>
    </div>
  );
}
