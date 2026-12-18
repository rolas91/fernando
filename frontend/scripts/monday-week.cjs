// Adapt only the week boundary in historical fixtures. Keep all other parity checks.
module.exports = function mondayWeek(source) {
  const updated = source.replace(
    /- (todayAtNoon|d|date|start)\.getDay\(\)/g,
    '- (($1.getDay() + 6) % 7)',
  );
  if (updated === source) throw new Error('Missing historical Sunday boundary');
  return updated;
};
