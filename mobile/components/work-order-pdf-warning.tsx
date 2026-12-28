import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { regenerateWorkOrderPdf, type FormSubmission } from '@/lib/forms-service';

export function WorkOrderPdfWarning({ submission, token, allowed, onClose, afterSave = false }: {
  afterSave?: boolean;
  submission: FormSubmission;
  token: string;
  allowed: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const insets = useSafeAreaInsets();
  const [sendCopy, setSendCopy] = useState(false);
  const customerEmail = submission.data?.clientEmail ?? submission.data?.client_email;
  const hasCustomerEmail = typeof customerEmail === 'string' && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(customerEmail.trim());
  const previouslyRequested = submission.data?.sendCopyToClient ?? submission.data?.send_copy_to_client;
  const regenerate = useMutation({
    mutationFn: () => regenerateWorkOrderPdf(token, submission, sendCopy),
    onSuccess: async () => {
      await Promise.all(['mobile-form-submissions', 'mobile-assignment-form-submissions',
        'mobile-assignment-detail', 'mobile-assignments'].map(key =>
        client.invalidateQueries({ queryKey: [key] })));
      onClose();
    },
  });
  const close = () => { if (!regenerate.isPending) onClose(); };
  return (
    <Modal visible animationType="fade" onRequestClose={close}>
      <View className="flex-1 bg-[#1b2c44] px-4" style={{ paddingTop: Math.max(insets.top, 24), paddingBottom: Math.max(insets.bottom, 24) }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" disabled={regenerate.isPending} onPress={close} className="mb-7 flex-row items-center gap-3 px-2">
          <Ionicons name="chevron-back" size={30} color="white" />
          <Text className="text-2xl font-bold text-white">Work Order Form</Text>
        </Pressable>
        <View className="flex-1 rounded-[28px] bg-white">
          <ScrollView contentContainerStyle={{ padding: 24, gap: 24, flexGrow: 1, justifyContent: 'center' }}>
            <View className="items-center">
              <View className="rounded-full bg-amber-50 p-6">
                <Ionicons name="warning-outline" size={48} color="#d99b18" />
              </View>
            </View>
            <Text accessibilityRole="header" className="text-center text-2xl font-extrabold text-slate-900">Work Order Update Required</Text>
            <Text className="text-center text-lg leading-7 text-slate-600">{afterSave
              ? 'Your changes have been saved, but the current Work Order PDF is outdated.'
              : 'The current Work Order PDF is outdated. Update it to include the latest changes.'}</Text>
            <View className="flex-row items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
              <Ionicons name="mail-outline" size={28} color="#946115" />
              <View className="flex-1 gap-1">
                <Text className="text-lg font-bold text-amber-900">Customer copy</Text>
                <Text className="text-base leading-6 text-amber-900">{previouslyRequested === true || previouslyRequested === 'true'
                  ? 'A customer copy was requested for the previous version of this Work Order.'
                  : 'You can send the updated Work Order to the customer.'}</Text>
              </View>
            </View>
            {allowed ? <>
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: sendCopy, disabled: regenerate.isPending || !hasCustomerEmail }}
                disabled={regenerate.isPending || !hasCustomerEmail} onPress={() => setSendCopy(value => !value)}
                className="flex-row items-center gap-3 py-2">
                <Ionicons name={sendCopy ? 'checkbox' : 'square-outline'} size={30} color={hasCustomerEmail ? '#1b2c44' : '#94a3b8'} />
                <Text className="flex-1 text-lg text-slate-900">Send updated copy to customer</Text>
              </Pressable>
              {!hasCustomerEmail && <Text className="text-amber-900">Add a valid customer email to the Work Order to send a copy.</Text>}
            </> : <Text className="text-amber-900">Ask an authorized supervisor to update the PDF.</Text>}
            {regenerate.error && <Text accessibilityRole="alert" className="text-red-700">{regenerate.error.message || 'Unable to regenerate. Please retry.'}</Text>}
            {allowed && <Pressable accessibilityRole="button" disabled={regenerate.isPending} onPress={() => regenerate.mutate()}
              className="items-center justify-center rounded-2xl bg-[#d90000] p-5">
              <Text className="text-xl font-bold text-white">{regenerate.isPending ? 'Updating…' : 'Resubmit Work Order'}</Text>
            </Pressable>}
            <Pressable accessibilityRole="button" disabled={regenerate.isPending} onPress={close} className="rounded-xl border border-slate-300 p-4">
              <Text className="text-center text-base font-bold text-slate-900">Close</Text>
            </Pressable>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
