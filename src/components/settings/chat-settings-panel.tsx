'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Bookmark, Layers, MessageSquareText, Tag } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SettingsPanelHead } from './settings-panel-head';
import { QuickRepliesManager } from './quick-replies-manager';
import { TagsSettings } from './tags/tags-settings';
import { ConversationLabelsSettings } from './tags/conversation-labels-settings';
import { FieldsAndTagsPanel } from './fields-and-tags-panel';
import { resolveChatView, type ChatView } from './settings-sections';

export function ChatSettingsPanel() {
  const searchParams = useSearchParams();
  const [activeTab, setActiveTab] = useState<ChatView>(() =>
    resolveChatView(searchParams.get('tab'), searchParams.get('view')),
  );

  return (
    <div className="space-y-6">
      <SettingsPanelHead
        title="Chat settings"
        description="Manage quick replies, tags, conversation labels, and custom contact fields."
      />

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as ChatView)}>
        <TabsList>
          <TabsTrigger value="quick-replies">
            <MessageSquareText className="mr-1.5 h-3.5 w-3.5" />
            Quick replies
          </TabsTrigger>
          <TabsTrigger value="tags">
            <Tag className="mr-1.5 h-3.5 w-3.5" />
            Tags
          </TabsTrigger>
          <TabsTrigger value="labels">
            <Bookmark className="mr-1.5 h-3.5 w-3.5" />
            Conversation labels
          </TabsTrigger>
          <TabsTrigger value="fields">
            <Layers className="mr-1.5 h-3.5 w-3.5" />
            Custom contact fields
          </TabsTrigger>
        </TabsList>

        <TabsContent value="quick-replies" className="mt-6">
          <QuickRepliesManager />
        </TabsContent>

        <TabsContent value="tags" className="mt-6">
          <TagsSettings />
        </TabsContent>

        <TabsContent value="labels" className="mt-6">
          <ConversationLabelsSettings />
        </TabsContent>

        <TabsContent value="fields" className="mt-6">
          <FieldsAndTagsPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}
