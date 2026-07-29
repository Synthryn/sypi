import { Text, View } from "./ui.tsx";

interface Props {
  value: string;
}

export function HeaderSection({ value }: Props) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>Label</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

export function InfoLine({ value }: Props) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>Detail</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

export function FooterNote({ value }: Props) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>Label</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}
