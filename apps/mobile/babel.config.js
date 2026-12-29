module.exports = (api) => {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: [
      // Reanimated v4 rule (C12): react-native-worklets/plugin MUST stay last.
      'react-native-worklets/plugin',
    ],
  };
};
