import { FormEvent, useState } from "react";
import { DisplayButton } from "components/display_components";
import { useCompanyData } from "utils/hooks/useAgentGuardQueries";
import { formatMoney } from "utils/helper_functions/format";
import { CatalogAction, CompanyData, InputField } from "utils/types";

interface PickOption {
  value: string;
  label: string;
}

// Bookings and customers are picked from a list, so nobody has to know a code. A cancelled booking cannot be changed, so it is left out.
function optionsFor(field: InputField, company?: CompanyData): PickOption[] | null {
  if (field.type === "booking") {
    return (company?.bookings || [])
      .filter((booking) => booking.status === "confirmed")
      .map((booking) => ({ value: booking.code, label: `${booking.code}: ${booking.title}, ${booking.customerName}, ${formatMoney(booking.amount)}` }));
  }
  if (field.type === "customer") return (company?.customers || []).map((customer) => ({ value: customer.code, label: `${customer.name} (${customer.code})` }));
  return null;
}

interface FieldBoxProps {
  field: InputField;
  options: PickOption[] | null;
  value: string;
  onChange: (value: string) => void;
}

const FieldBox = ({ field, options, value, onChange }: FieldBoxProps) => {
  const id = `action-${field.name}`;
  const shared = { id, className: "field-input", value, required: true };
  return (
    <div>
      <label htmlFor={id} className="field-label">
        {field.label}
      </label>
      {options ? (
        <select {...shared} onChange={(event) => onChange(event.target.value)}>
          <option value="">Choose a {field.label.toLowerCase()}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field.type === "longText" ? (
        <textarea {...shared} className="field-input min-h-[96px]" maxLength={field.max} onChange={(event) => onChange(event.target.value)} />
      ) : field.type === "number" ? (
        <input {...shared} type="number" inputMode="numeric" min={field.min} max={field.max} step={1} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input {...shared} type={field.type} maxLength={field.type === "text" ? field.max : undefined} onChange={(event) => onChange(event.target.value)} />
      )}
    </div>
  );
};

interface ActionFormProps {
  actions: CatalogAction[];
  sending: boolean;
  disabled: boolean;
  onSend: (action: CatalogAction, params: Record<string, unknown>, reason: string) => void;
}

// One box per detail. The server says which boxes each action needs, so a new action gets its form with no extra work.
export const ActionForm = ({ actions, sending, disabled, onSend }: ActionFormProps) => {
  const { data: company } = useCompanyData();
  const [actionKey, setActionKey] = useState("");
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");

  const action = actions.find((item) => item.key === actionKey) || actions[0];
  if (!action) return null;

  const boxes = action.inputFields.map((field) => {
    const options = optionsFor(field, company);
    const value = typed[field.name] ?? String(action.exampleParams[field.name] ?? "");
    // A booking that was just cancelled leaves the list, so the person has to choose another one.
    return { field, options, value: options && !options.some((option) => option.value === value) ? "" : value };
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSend(action, Object.fromEntries(boxes.map(({ field, value }) => [field.name, field.type === "number" ? Number(value) : value])), reason);
  };

  return (
    <form onSubmit={submit} className="mt-3 flex flex-col gap-3 rounded-lg border border-line bg-sheet p-4">
      <div>
        <label htmlFor="manual-action" className="field-label">
          Action
        </label>
        <select
          id="manual-action"
          className="field-input"
          value={action.key}
          onChange={(event) => {
            setActionKey(event.target.value);
            setTyped({}); // the boxes differ per action, so start again from the example
          }}
        >
          {actions.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-ink-faint">{action.description}</p>
      </div>
      {boxes.map(({ field, options, value }) => (
        <FieldBox key={`${action.key}-${field.name}`} field={field} options={options} value={value} onChange={(next) => setTyped((current) => ({ ...current, [field.name]: next }))} />
      ))}
      <div>
        <label htmlFor="manual-reason" className="field-label">
          Agent's reason (optional)
        </label>
        <input id="manual-reason" className="field-input" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Customer asked in chat" maxLength={500} />
      </div>
      <div>
        <DisplayButton type="submit" variant="primary" loading={sending} disabled={disabled}>
          Send to AgentGuard
        </DisplayButton>
      </div>
    </form>
  );
};
