import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

type Action = { icon: string; label: string; onPress: () => void; primary?: boolean; disabled?: boolean };

export default function ActionRow({ title, actions }: { title: string; actions: Action[] }) {
  return (
    <View style={{ backgroundColor: '#FFFFFF', paddingHorizontal: 20, paddingTop: 12, paddingBottom: 14, borderBottomWidth: 1, borderBottomColor: '#E8E5DF' }}>
      <Text style={{ fontSize: 12, color: '#8A8D90', marginBottom: 10 }}>{title}</Text>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        {actions.map(a => (
          <TouchableOpacity key={a.label} accessibilityRole="button" accessibilityLabel={a.label}
            disabled={a.disabled} onPress={a.onPress}
            style={{ flex: 1, alignItems: 'center', opacity: a.disabled ? 0.4 : 1 }}>
            <View style={{ width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: a.primary ? '#F28C28' : '#FFF1E2' }}>
              <Ionicons name={a.icon as any} size={22} color={a.primary ? '#2B2F33' : '#CC6410'} />
            </View>
            <Text style={{ fontSize: 12, lineHeight: 15, color: '#2B2F33', marginTop: 5, textAlign: 'center' }}>{a.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}
