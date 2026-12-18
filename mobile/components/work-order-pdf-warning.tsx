import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { regenerateWorkOrderPdf, type FormSubmission } from '@/lib/forms-service';

export function WorkOrderPdfWarning({ submission, token, allowed, onClose }: {
  submission: FormSubmission;
  token: string;
  allowed: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const regenerate = useMutation({
    mutationFn: () => regenerateWorkOrderPdf(token, submission),
    onSuccess: async () => {
      await Promise.all(['mobile-form-submissions', 'mobile-assignment-form-submissions',
        'mobile-assignment-detail', 'mobile-assignments'].map(key =>
        client.invalidateQueries({ queryKey: [key] })));
      onClose();
    },
  });
  const close = () => { if (!regenerate.isPending) onClose(); };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View className="flex-1 justify-center bg-black/50 px-5">
        <View className="max-h-[90%] rounded-3xl bg-white">
          <ScrollView contentContainerStyle={{ padding: 22, gap: 16 }}>
            <View className="items-center">
              <View className="rounded-full bg-amber-50 p-4">
                <Ionicons name="warning" size={40} color="#ed9800" />
              </View>
            </View>
            <Pressable accessibilityLabel="Close" onPress={close} className="absolute right-4 top-4 p-1">
              <Ionicons name="close" size={26} color="#64748b" />
            </Pressable>
            <Text accessibilityRole="header" className="text-center text-2xl font-extrabold text-slate-900">Work Order Update Required</Text>
            <Text className="text-center text-base leading-6 text-slate-600">Your changes have been saved. The previous Work Order PDF does not reflect these changes.</Text>
            <View className="flex-row items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
              <Ionicons name="document-text-outline" size={30} color="#b45309" />
              <Text className="flex-1 font-bold leading-5 text-amber-900">
                {allowed ? 'Regenerate the PDF with the latest changes. No email will be sent.' : 'Ask an authorized supervisor to update the PDF.'}
              </Text>
            </View>
            {regenerate.error && <Text accessibilityRole="alert" className="text-red-700">{regenerate.error.message || 'Unable to regenerate. Please retry.'}</Text>}
            {allowed && <Pressable accessibilityRole="button" disabled={regenerate.isPending} onPress={() => regenerate.mutate()}
              className="flex-row items-center justify-center gap-2 rounded-xl bg-red-700 p-4">
              <Ionicons name="refresh" size={22} color="white" />
              <Text className="text-base font-bold text-white">{regenerate.isPending ? 'Regenerating…' : 'Regenerate PDF'}</Text>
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
