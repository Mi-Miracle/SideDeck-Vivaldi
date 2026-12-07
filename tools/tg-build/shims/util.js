const inspect = function () { return ''; }; inspect.custom = Symbol.for('nodejs.util.inspect.custom');
module.exports = { inspect, _extend: Object.assign, promisify: (f) => f, TextEncoder, TextDecoder };
