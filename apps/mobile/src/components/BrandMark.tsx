import { View } from 'react-native';

interface BrandMarkProps {
  size?: number;
  color: string;
}

/**
 * Quiet M-cadence brand mark ("Mora · 词拍"), mathematically unified with desktop
 * BrandMark.tsx on the same 24x24 optical grid using zero-dependency native Views.
 */
export function BrandMark({ size = 22, color }: BrandMarkProps) {
  const s = size / 24;
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, position: 'relative' }}
    >
      <View
        style={{
          position: 'absolute',
          left: 4.3 * s,
          top: 4.5 * s,
          width: 3.6 * s,
          height: 15 * s,
          borderRadius: 1.8 * s,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: 10.2 * s,
          top: 4.5 * s,
          width: 3.6 * s,
          height: 9.4 * s,
          borderRadius: 1.8 * s,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: 10.15 * s,
          top: 15.8 * s,
          width: 3.7 * s,
          height: 3.7 * s,
          borderRadius: 1.85 * s,
          backgroundColor: color,
          opacity: 0.52,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: 16.1 * s,
          top: 4.5 * s,
          width: 3.6 * s,
          height: 15 * s,
          borderRadius: 1.8 * s,
          backgroundColor: color,
        }}
      />
    </View>
  );
}
