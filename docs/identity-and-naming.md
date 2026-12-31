# APEX Identity and Naming

This document explains the origins of APEX's names and logo, what each name refers to, and how to use them consistently. Runtime behavior belongs in [Architecture](architecture.md), settings in [Configuration](configuration.md), and HTTP contracts in [API](api.md).

## APEX and the logo

**APEX** is a local-first personal intelligence workspace. Its name stands for **Automated Personal Environment Xylem** and draws its meaning primarily from nature.

In a plant, xylem carries water and minerals upward from the roots. The name originally evoked the flow of evidence into a briefing.

The word *apex* adds the food-chain imagery: the top of a pyramid and the position of an apex predator. The logo brings these ideas together in an A-shaped food-chain pyramid with an upward xylem channel at its center.

<p align="center">
  <img
    src="assets/apex-logo.png"
    alt="The APEX logo, combining an A-shaped food-chain pyramid with a central upward xylem channel"
    width="420"
  >
</p>

## APEX Agent and Lynx

**Lynx** is the fixed name of the **APEX Agent**, the application's single built-in assistant. The animal connects its name to the predator theme of the pyramid, while the northern constellation connects it to APEX's deep-space aesthetic. Introduced by Johannes Hevelius, the constellation was named for the keen eyesight needed to discern its faint stars. Observation is the link between the two references.

The Lynx drawer lets you read conversations and saved briefings within the selected project scope. **Catch me up** starts a conversation. **Catch Up** names a historical briefing profile.

APEX retains the legacy `agent_display_name` field for recovery. It has no effect on the interface or assistant instructions. Its role remains APEX Agent, with the internal key `apex`.

The selected **model** determines how the Agent runs, including its provider, reasoning controls, context limits, and available model capabilities. Changing the model does not select a different Agent. The assistant role and APEX's safety rules remain the same.

**Cortex Engine** names the backend that runs Agent turns and coordinates context, tools and model providers.

## Screens and workspaces

APEX opens on **Home**. Up to four projects can be **In focus** together.
Other live projects stay **On deck**. **General** holds thoughts without a
project. The project screen takes its name from the project. **Library**
holds references and **History** shows the project chronology. **Desk**
and **Activity** remain in older records and compatibility interfaces.

**Lynx** opens over the workspace for conversations about one project or **All projects**.

**Portfolio** names the project data model and API. See [frontend experience settings](configuration.md#frontend-experience) for compatibility with existing profiles.

## Briefing profiles

**Daily**, **Catch Up** and **Deep** identify [historical briefing profiles](configuration.md#briefing-profiles). They appear in saved sessions.

## Naming rules

- Use **APEX** for the application as a whole.
- Use **APEX Agent** when referring to the built-in assistant role, and **Lynx** when referring to its name.
- Use **Lynx drawer** for the user interface and **Cortex Engine** for backend execution.
- Use model, provider, and runtime names directly; do not turn them into Agent identities.
- Use **Daily**, **Catch Up**, and **Deep** only for briefing profiles.
