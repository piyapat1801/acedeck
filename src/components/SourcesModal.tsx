/* ── SourcesModal — Multi-Source Manager, Raw Paste & Backup/Export (shadcn/ui) ── */

import React, { useState, useEffect } from 'react';
import type { Source, AppStore } from '@/types';
import type { NotifyFn } from '@/hooks/useToast';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { SourcesListTab } from './sources/SourcesListTab';
import { AddSourceTab } from './sources/AddSourceTab';
import { RawPasteTab } from './sources/RawPasteTab';
import { BackupExportTab } from './sources/BackupExportTab';

interface SourcesModalProps {
  open: boolean;
  sources: Source[];
  store: AppStore;
  syncing?: boolean;
  isBusy?: boolean;
  onClose: () => void;
  onAddSource: (source: Source) => void;
  onRemoveSource: (id: string) => void;
  onToggleSource: (id: string) => void;
  onSyncAll: () => Promise<void> | void;
  onSyncOne: (id: string) => Promise<void> | void;
  onImportPaste: (items: { cid: string; label: string }[]) => void;
  onImportStore: (store: AppStore) => Promise<boolean> | boolean | void;
  onExportM3U: () => void;
  onRestorePresets: () => Promise<void> | void;
  onPurgeJunk: () => Promise<{ purged: number; remaining: number } | null>;
  onNotify?: NotifyFn;
}

type TabKey = 'sources' | 'add' | 'paste' | 'export';

export const SourcesModal: React.FC<SourcesModalProps> = ({
  open,
  sources,
  store,
  syncing = false,
  isBusy = false,
  onClose,
  onAddSource,
  onRemoveSource,
  onToggleSource,
  onSyncAll,
  onSyncOne,
  onImportPaste,
  onImportStore,
  onExportM3U,
  onRestorePresets,
  onPurgeJunk,
  onNotify,
}) => {
  const [tab, setTab] = useState<TabKey>('sources');

  useEffect(() => {
    if (open) setTab('sources');
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={isOpen => !isOpen && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>จัดการแหล่งข้อมูล</DialogTitle>
          <DialogDescription>
            เพิ่มแหล่งลิงก์ M3U / Ace Stream ซิงค์ช่อง วาง Content ID หรือสำรองข้อมูล
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={v => setTab(v as TabKey)}
          className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 py-4"
        >
          <TabsList className="h-auto min-h-9 w-full justify-start overflow-x-auto">
            <TabsTrigger value="sources">แหล่งข้อมูล ({sources.length})</TabsTrigger>
            <TabsTrigger value="add">เพิ่มใหม่</TabsTrigger>
            <TabsTrigger value="paste">วาง ID</TabsTrigger>
            <TabsTrigger value="export">สำรองและส่งออก</TabsTrigger>
          </TabsList>

          <div className="min-h-0 flex-1 overflow-y-auto pt-1">
            <TabsContent value="sources" className="mt-3">
              <SourcesListTab
                sources={sources}
                syncing={syncing}
                isBusy={isBusy}
                onToggle={onToggleSource}
                onRemove={onRemoveSource}
                onSyncAll={onSyncAll}
                onSyncOne={onSyncOne}
                onRestorePresets={onRestorePresets}
                onPurgeJunk={onPurgeJunk}
                onGoAdd={() => setTab('add')}
              />
            </TabsContent>

            <TabsContent value="add" className="mt-3">
              <AddSourceTab
                existingUrls={sources.map(s => s.url)}
                onAdd={src => {
                  onAddSource(src);
                  setTab('sources');
                }}
              />
            </TabsContent>

            <TabsContent value="paste" className="mt-3">
              <RawPasteTab onImport={onImportPaste} />
            </TabsContent>

            <TabsContent value="export" className="mt-3">
              <BackupExportTab
                store={store}
                onImportStore={onImportStore}
                onExportM3U={onExportM3U}
                onNotify={onNotify}
              />
            </TabsContent>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
};
