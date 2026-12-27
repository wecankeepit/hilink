/** Something a visitor should be told about their own AI account, in words for them. `kind`: signin | credit | busy | file | other. */
class AccountError extends Error {
    constructor(kind, message, detail) {
        super(message);
        this.account = kind;
        this.detail = detail || "";
    }
}

module.exports = { AccountError };
