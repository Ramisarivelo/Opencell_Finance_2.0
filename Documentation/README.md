# Documentation — Opencell Finance

Ce dossier rassemble la documentation technique, le guide utilisateur, les diagrammes et les
rapports de cohérence. Les affirmations décrivent le code examiné ; elles ne prouvent pas à elles
seules la configuration ou le fonctionnement des environnements déployés.

## Document consolidé

- [Documentation technique complète](./Documentation_Technique_Finale.md) — version de lecture
  unique réunissant les documents techniques, le guide utilisateur, le rapport de cohérence et les
  sources des treize diagrammes Mermaid. Les documents originaux restent disponibles ci-dessous.
- [Guide utilisateur final](./Guide_Utilisateur_Final.md) — parcours consolidés avec les règles,
  rôles, dépendances et limites relevés dans le reste du dossier.

## Parcours de lecture

### Comprendre l’application

- [Audit général et cartographie](./documentation_technique/01_Audit_General_Projet.md)
- [Présentation générale](./documentation_technique/01_Presentation_Generale.md)
- [Architecture logicielle](./documentation_technique/02_Architecture_Software.md)
- [Analyse fonctionnelle et métier](./documentation_technique/03_Analyse_Fonctionnelle_Metier.md)
- [Spécifications fonctionnelles et techniques](./documentation_technique/03_Specifications_Fonctionnelles_Techniques.md)

### Références techniques

- [Algorithmes et traitements](./documentation_technique/04_Algorithmes_Traitements.md)
- [Modèle de données](./documentation_technique/05_Modele_Donnees.md)
- [Installation et configuration](./documentation_technique/06_Installation_Configuration.md)
- [API et intégrations](./documentation_technique/07_API_Integrations.md)
- [Sécurité et maintenance](./documentation_technique/08_Securite_Maintenance.md)
- [Tests et validation](./documentation_technique/09_Tests_Validation.md)

### Utiliser l’application et consulter les diagrammes

- [Guide utilisateur final](./Guide_Utilisateur_Final.md)
- [Guide utilisateur complet](./guide_utilisateur/Guide_Utilisateur_Complet.md)
- [Diagrammes d’architecture](./diagrammes/architecture/)
- [Diagrammes de données](./diagrammes/donnees/)
- [Rapport de cohérence des diagrammes](./rapport_coherence/09_Rapport_Coherence.md)

## Audit documentaire final

Le résultat du contrôle global est consigné dans le [rapport d’audit documentaire](./documentation_technique/10_Rapport_Audit_Documentation.md).
Il conclut à une documentation **validée avec réserves** : l’interface et les services de production
n’ont pas pu être vérifiés dans cet audit et aucune capture réelle n’est fournie.

Les diagrammes sont des sources Mermaid éditables (`.mmd`). L’absence de dossiers UML ou processus
dédiés ne signifie pas que des fonctions de l’application manquent : les diagrammes retenus sont
ceux dont les composants et flux sont traçables aux sources disponibles.
