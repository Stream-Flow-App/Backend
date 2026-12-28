/** An answer that is not a crash: thrown anywhere, sent by the controller as it is. */
module.exports = (status, message) => Object.assign(new Error(message), { status, isRefusal: true });
