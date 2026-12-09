export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      ai_behavior_versions: {
        Row: {
          change: string;
          config: NonNullable<Json>;
          created_at: string;
          created_by: string | null;
          instructions: NonNullable<Json>;
          restored_from: number | null;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          change: string;
          config: NonNullable<Json>;
          created_at?: string;
          created_by?: string | null;
          instructions: NonNullable<Json>;
          restored_from?: number | null;
          version: number;
        };
        Update: {
          change?: string;
          config?: NonNullable<Json>;
          created_at?: string;
          created_by?: string | null;
          instructions?: NonNullable<Json>;
          restored_from?: number | null;
          version?: number;
        };
        Relationships: [];
      };
      ai_global_instructions: {
        Row: {
          category: string;
          created_at: string;
          created_by: string | null;
          description: string;
          enabled: boolean;
          id: string;
          priority: number;
          title: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          category: string;
          created_at?: string;
          created_by?: string | null;
          description: string;
          enabled?: boolean;
          id?: string;
          priority?: number;
          title: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          category?: string;
          created_at?: string;
          created_by?: string | null;
          description?: string;
          enabled?: boolean;
          id?: string;
          priority?: number;
          title?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      ai_usage_records: {
        Row: {
          actor_user_id: string | null;
          cached_tokens: number;
          conversation_id: string | null;
          cost_usd: number | null;
          created_at: string;
          embedding_model: string | null;
          embedding_tokens: number;
          error_code: string | null;
          flags: string[];
          id: string;
          input_tokens: number;
          kind: string;
          language: string | null;
          latency_ms: number | null;
          mock: boolean;
          model: string;
          outcome: string;
          output_tokens: number;
          provider: string;
          reply_message_id: string | null;
          retrieval: NonNullable<Json>;
          tenant_id: string;
          timings: Json | null;
          trigger_message_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          actor_user_id?: string | null;
          cached_tokens?: number;
          conversation_id?: string | null;
          cost_usd?: number | null;
          created_at?: string;
          embedding_model?: string | null;
          embedding_tokens?: number;
          error_code?: string | null;
          flags?: string[];
          id?: string;
          input_tokens?: number;
          kind: string;
          language?: string | null;
          latency_ms?: number | null;
          mock: boolean;
          model: string;
          outcome: string;
          output_tokens?: number;
          provider: string;
          reply_message_id?: string | null;
          retrieval?: NonNullable<Json>;
          tenant_id: string;
          timings?: Json | null;
          trigger_message_id?: string | null;
        };
        Update: {
          actor_user_id?: string | null;
          cached_tokens?: number;
          conversation_id?: string | null;
          cost_usd?: number | null;
          created_at?: string;
          embedding_model?: string | null;
          embedding_tokens?: number;
          error_code?: string | null;
          flags?: string[];
          id?: string;
          input_tokens?: number;
          kind?: string;
          language?: string | null;
          latency_ms?: number | null;
          mock?: boolean;
          model?: string;
          outcome?: string;
          output_tokens?: number;
          provider?: string;
          reply_message_id?: string | null;
          retrieval?: NonNullable<Json>;
          tenant_id?: string;
          timings?: Json | null;
          trigger_message_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "ai_usage_records_tenant_id_conversation_id_fkey";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "ai_usage_records_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      assistant_configurations: {
        Row: {
          agent_idle_minutes: number;
          assist_after_handover: boolean;
          business_description: string;
          created_at: string;
          display_name: string;
          enabled: boolean;
          fixed_language: string;
          handover_message: string | null;
          monthly_reply_limit: number;
          monthly_token_limit: number;
          reply_language_mode: string;
          send_handover_message: boolean;
          tenant_id: string;
          tenant_instructions: string;
          tone: string;
          updated_at: string;
          updated_by: string | null;
          weak_context_action: string;
        };
        ComputedFields: never;
        Insert: {
          agent_idle_minutes?: number;
          assist_after_handover?: boolean;
          business_description?: string;
          created_at?: string;
          display_name?: string;
          enabled?: boolean;
          fixed_language?: string;
          handover_message?: string | null;
          monthly_reply_limit?: number;
          monthly_token_limit?: number;
          reply_language_mode?: string;
          send_handover_message?: boolean;
          tenant_id: string;
          tenant_instructions?: string;
          tone?: string;
          updated_at?: string;
          updated_by?: string | null;
          weak_context_action?: string;
        };
        Update: {
          agent_idle_minutes?: number;
          assist_after_handover?: boolean;
          business_description?: string;
          created_at?: string;
          display_name?: string;
          enabled?: boolean;
          fixed_language?: string;
          handover_message?: string | null;
          monthly_reply_limit?: number;
          monthly_token_limit?: number;
          reply_language_mode?: string;
          send_handover_message?: boolean;
          tenant_id?: string;
          tenant_instructions?: string;
          tone?: string;
          updated_at?: string;
          updated_by?: string | null;
          weak_context_action?: string;
        };
        Relationships: [
          {
            foreignKeyName: "assistant_configurations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      audit_logs: {
        Row: {
          action: string;
          actor_role: string | null;
          actor_type: string;
          actor_user_id: string | null;
          created_at: string;
          id: string;
          ip_hash: string | null;
          metadata: NonNullable<Json>;
          target_id: string | null;
          target_type: string | null;
          tenant_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_role?: string | null;
          actor_type: string;
          actor_user_id?: string | null;
          created_at?: string;
          id?: string;
          ip_hash?: string | null;
          metadata?: NonNullable<Json>;
          target_id?: string | null;
          target_type?: string | null;
          tenant_id?: string | null;
        };
        Update: {
          action?: string;
          actor_role?: string | null;
          actor_type?: string;
          actor_user_id?: string | null;
          created_at?: string;
          id?: string;
          ip_hash?: string | null;
          metadata?: NonNullable<Json>;
          target_id?: string | null;
          target_type?: string | null;
          tenant_id?: string | null;
        };
        Relationships: [];
      };
      automation_runs: {
        Row: {
          ai_allowed: boolean | null;
          conversation_id: string | null;
          created_at: string;
          dedupe_key: string;
          id: string;
          kind: string;
          message_id: string | null;
          outcome: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          ai_allowed?: boolean | null;
          conversation_id?: string | null;
          created_at?: string;
          dedupe_key: string;
          id?: string;
          kind: string;
          message_id?: string | null;
          outcome: string;
          tenant_id: string;
        };
        Update: {
          ai_allowed?: boolean | null;
          conversation_id?: string | null;
          created_at?: string;
          dedupe_key?: string;
          id?: string;
          kind?: string;
          message_id?: string | null;
          outcome?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "automation_runs_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      automation_settings: {
        Row: {
          ai_active_when: string;
          business_hours: NonNullable<Json>;
          closures: string[];
          created_at: string;
          enabled: boolean;
          followups_enabled: boolean;
          lead_ask_consent: boolean;
          lead_capture_enabled: boolean;
          lead_done_message: string;
          lead_fields: NonNullable<Json>;
          lead_intro: string;
          out_of_hours_enabled: boolean;
          out_of_hours_message: string;
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
          welcome_enabled: boolean;
          welcome_message: string;
        };
        ComputedFields: never;
        Insert: {
          ai_active_when?: string;
          business_hours?: NonNullable<Json>;
          closures?: string[];
          created_at?: string;
          enabled?: boolean;
          followups_enabled?: boolean;
          lead_ask_consent?: boolean;
          lead_capture_enabled?: boolean;
          lead_done_message?: string;
          lead_fields?: NonNullable<Json>;
          lead_intro?: string;
          out_of_hours_enabled?: boolean;
          out_of_hours_message?: string;
          tenant_id: string;
          updated_at?: string;
          updated_by?: string | null;
          welcome_enabled?: boolean;
          welcome_message?: string;
        };
        Update: {
          ai_active_when?: string;
          business_hours?: NonNullable<Json>;
          closures?: string[];
          created_at?: string;
          enabled?: boolean;
          followups_enabled?: boolean;
          lead_ask_consent?: boolean;
          lead_capture_enabled?: boolean;
          lead_done_message?: string;
          lead_fields?: NonNullable<Json>;
          lead_intro?: string;
          out_of_hours_enabled?: boolean;
          out_of_hours_message?: string;
          tenant_id?: string;
          updated_at?: string;
          updated_by?: string | null;
          welcome_enabled?: boolean;
          welcome_message?: string;
        };
        Relationships: [
          {
            foreignKeyName: "automation_settings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      baileys_auth_keys: {
        Row: {
          category: string;
          ciphertext: string;
          connection_id: string;
          key_id: string;
          key_version: number;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          category: string;
          ciphertext: string;
          connection_id: string;
          key_id: string;
          key_version: number;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          category?: string;
          ciphertext?: string;
          connection_id?: string;
          key_id?: string;
          key_version?: number;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "baileys_auth_keys_tenant_id_connection_id_fkey";
            columns: ["tenant_id", "connection_id"];
            isOneToOne: false;
            referencedRelation: "whatsapp_connections";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      billing_invoices: {
        Row: {
          amount_minor: number;
          bill_to_name: string | null;
          created_at: string;
          created_by: string | null;
          currency: string;
          description: string;
          due_at: string;
          id: string;
          issued_at: string;
          number: string;
          paid_at: string | null;
          paid_verification: string | null;
          period_end: string;
          period_start: string;
          plan_id: string | null;
          provider: string;
          status: string;
          tenant_id: string | null;
          updated_at: string;
          void_reason: string | null;
          voided_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          bill_to_name?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency: string;
          description: string;
          due_at: string;
          id?: string;
          issued_at?: string;
          number: string;
          paid_at?: string | null;
          paid_verification?: string | null;
          period_end: string;
          period_start: string;
          plan_id?: string | null;
          provider?: string;
          status?: string;
          tenant_id?: string | null;
          updated_at?: string;
          void_reason?: string | null;
          voided_at?: string | null;
        };
        Update: {
          amount_minor?: number;
          bill_to_name?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          description?: string;
          due_at?: string;
          id?: string;
          issued_at?: string;
          number?: string;
          paid_at?: string | null;
          paid_verification?: string | null;
          period_end?: string;
          period_start?: string;
          plan_id?: string | null;
          provider?: string;
          status?: string;
          tenant_id?: string | null;
          updated_at?: string;
          void_reason?: string | null;
          voided_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "billing_invoices_plan_id_fkey";
            columns: ["plan_id"];
            isOneToOne: false;
            referencedRelation: "plans";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "billing_invoices_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contact_consents: {
        Row: {
          actor_user_id: string | null;
          contact_id: string;
          created_at: string;
          evidence: string | null;
          granted: boolean;
          id: string;
          purpose: string;
          source: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_user_id?: string | null;
          contact_id: string;
          created_at?: string;
          evidence?: string | null;
          granted: boolean;
          id?: string;
          purpose: string;
          source: string;
          tenant_id: string;
        };
        Update: {
          actor_user_id?: string | null;
          contact_id?: string;
          created_at?: string;
          evidence?: string | null;
          granted?: boolean;
          id?: string;
          purpose?: string;
          source?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "contact_consents_tenant_id_contact_id_fkey";
            columns: ["tenant_id", "contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "contact_consents_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      contacts: {
        Row: {
          app_contact_name: string | null;
          bsuid: string | null;
          created_at: string;
          first_seen_at: string;
          follow_up_consent_at: string | null;
          id: string;
          in_app_contacts: boolean;
          last_seen_at: string;
          marketing_opted_out_at: string | null;
          opted_out_at: string | null;
          profile_name: string | null;
          source: string;
          tenant_id: string;
          updated_at: string;
          username: string | null;
          wa_id: string | null;
          wa_lid: string | null;
        };
        ComputedFields: never;
        Insert: {
          app_contact_name?: string | null;
          bsuid?: string | null;
          created_at?: string;
          first_seen_at?: string;
          follow_up_consent_at?: string | null;
          id?: string;
          in_app_contacts?: boolean;
          last_seen_at?: string;
          marketing_opted_out_at?: string | null;
          opted_out_at?: string | null;
          profile_name?: string | null;
          source: string;
          tenant_id: string;
          updated_at?: string;
          username?: string | null;
          wa_id?: string | null;
          wa_lid?: string | null;
        };
        Update: {
          app_contact_name?: string | null;
          bsuid?: string | null;
          created_at?: string;
          first_seen_at?: string;
          follow_up_consent_at?: string | null;
          id?: string;
          in_app_contacts?: boolean;
          last_seen_at?: string;
          marketing_opted_out_at?: string | null;
          opted_out_at?: string | null;
          profile_name?: string | null;
          source?: string;
          tenant_id?: string;
          updated_at?: string;
          username?: string | null;
          wa_id?: string | null;
          wa_lid?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "contacts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      conversation_events: {
        Row: {
          actor_user_id: string | null;
          conversation_id: string;
          created_at: string;
          id: string;
          kind: string;
          metadata: NonNullable<Json>;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_user_id?: string | null;
          conversation_id: string;
          created_at?: string;
          id?: string;
          kind: string;
          metadata?: NonNullable<Json>;
          tenant_id: string;
        };
        Update: {
          actor_user_id?: string | null;
          conversation_id?: string;
          created_at?: string;
          id?: string;
          kind?: string;
          metadata?: NonNullable<Json>;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "conversation_events_tenant_id_conversation_id_fkey";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "conversation_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      conversation_photo_offers: {
        Row: {
          conversation_id: string;
          created_at: string;
          expires_at: string;
          id: string;
          offer_message_id: string | null;
          product_ids: string[];
          resolved_at: string | null;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          conversation_id: string;
          created_at?: string;
          expires_at: string;
          id?: string;
          offer_message_id?: string | null;
          product_ids: string[];
          resolved_at?: string | null;
          status?: string;
          tenant_id: string;
        };
        Update: {
          conversation_id?: string;
          created_at?: string;
          expires_at?: string;
          id?: string;
          offer_message_id?: string | null;
          product_ids?: string[];
          resolved_at?: string | null;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "conversation_photo_offers_offer_message_id_fkey";
            columns: ["offer_message_id"];
            isOneToOne: false;
            referencedRelation: "messages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "conversation_photo_offers_tenant_id_conversation_id_fkey";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "conversation_photo_offers_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      conversations: {
        Row: {
          assigned_user_id: string | null;
          connection_id: string;
          contact_id: string;
          control_mode: string;
          created_at: string;
          id: string;
          last_inbound_at: string | null;
          last_message_at: string | null;
          last_message_preview: string | null;
          resolved_at: string | null;
          status: string;
          tenant_id: string;
          unread_count: number;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          assigned_user_id?: string | null;
          connection_id: string;
          contact_id: string;
          control_mode?: string;
          created_at?: string;
          id?: string;
          last_inbound_at?: string | null;
          last_message_at?: string | null;
          last_message_preview?: string | null;
          resolved_at?: string | null;
          status?: string;
          tenant_id: string;
          unread_count?: number;
          updated_at?: string;
          version?: number;
        };
        Update: {
          assigned_user_id?: string | null;
          connection_id?: string;
          contact_id?: string;
          control_mode?: string;
          created_at?: string;
          id?: string;
          last_inbound_at?: string | null;
          last_message_at?: string | null;
          last_message_preview?: string | null;
          resolved_at?: string | null;
          status?: string;
          tenant_id?: string;
          unread_count?: number;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "conversations_tenant_id_connection_id_fkey";
            columns: ["tenant_id", "connection_id"];
            isOneToOne: false;
            referencedRelation: "whatsapp_connections";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "conversations_tenant_id_contact_id_fkey";
            columns: ["tenant_id", "contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "conversations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      customer_addresses: {
        Row: {
          city: string | null;
          created_at: string;
          customer_id: string;
          id: string;
          instructions: string | null;
          last_used_at: string;
          line1: string;
          line2: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          city?: string | null;
          created_at?: string;
          customer_id: string;
          id?: string;
          instructions?: string | null;
          last_used_at?: string;
          line1: string;
          line2?: string | null;
          tenant_id: string;
        };
        Update: {
          city?: string | null;
          created_at?: string;
          customer_id?: string;
          id?: string;
          instructions?: string | null;
          last_used_at?: string;
          line1?: string;
          line2?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "customer_addresses_tenant_id_customer_id_fkey";
            columns: ["tenant_id", "customer_id"];
            isOneToOne: false;
            referencedRelation: "customers";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "customer_addresses_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      customers: {
        Row: {
          contact_id: string | null;
          created_at: string;
          email: string | null;
          first_order_at: string | null;
          id: string;
          last_order_at: string | null;
          name: string;
          notes: string;
          phone_e164: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          contact_id?: string | null;
          created_at?: string;
          email?: string | null;
          first_order_at?: string | null;
          id?: string;
          last_order_at?: string | null;
          name: string;
          notes?: string;
          phone_e164?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          contact_id?: string | null;
          created_at?: string;
          email?: string | null;
          first_order_at?: string | null;
          id?: string;
          last_order_at?: string | null;
          name?: string;
          notes?: string;
          phone_e164?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "customers_contact_id_fkey";
            columns: ["contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "customers_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      data_exports: {
        Row: {
          attempts: number;
          completed_at: string | null;
          created_at: string;
          error: string | null;
          expires_at: string | null;
          file_path: string | null;
          file_size: number | null;
          id: string;
          requested_by: string | null;
          row_counts: NonNullable<Json>;
          started_at: string | null;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number;
          completed_at?: string | null;
          created_at?: string;
          error?: string | null;
          expires_at?: string | null;
          file_path?: string | null;
          file_size?: number | null;
          id?: string;
          requested_by?: string | null;
          row_counts?: NonNullable<Json>;
          started_at?: string | null;
          status?: string;
          tenant_id: string;
        };
        Update: {
          attempts?: number;
          completed_at?: string | null;
          created_at?: string;
          error?: string | null;
          expires_at?: string | null;
          file_path?: string | null;
          file_size?: number | null;
          id?: string;
          requested_by?: string | null;
          row_counts?: NonNullable<Json>;
          started_at?: string | null;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "data_exports_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      delivery_zones: {
        Row: {
          active: boolean;
          created_at: string;
          eta_text: string | null;
          fee: number;
          free_over: number | null;
          id: string;
          is_default: boolean;
          method: string;
          name: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          created_at?: string;
          eta_text?: string | null;
          fee?: number;
          free_over?: number | null;
          id?: string;
          is_default?: boolean;
          method?: string;
          name: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          created_at?: string;
          eta_text?: string | null;
          fee?: number;
          free_over?: number | null;
          id?: string;
          is_default?: boolean;
          method?: string;
          name?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "delivery_zones_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      encrypted_credentials: {
        Row: {
          ciphertext: string | null;
          connection_id: string;
          created_at: string;
          expires_at: string | null;
          id: string;
          key_version: number;
          kind: string;
          revoked_at: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          ciphertext?: string | null;
          connection_id: string;
          created_at?: string;
          expires_at?: string | null;
          id?: string;
          key_version: number;
          kind: string;
          revoked_at?: string | null;
          tenant_id: string;
        };
        Update: {
          ciphertext?: string | null;
          connection_id?: string;
          created_at?: string;
          expires_at?: string | null;
          id?: string;
          key_version?: number;
          kind?: string;
          revoked_at?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "encrypted_credentials_tenant_id_connection_id_fkey";
            columns: ["tenant_id", "connection_id"];
            isOneToOne: false;
            referencedRelation: "whatsapp_connections";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      internal_notes: {
        Row: {
          author_user_id: string | null;
          body: string;
          conversation_id: string;
          created_at: string;
          id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          author_user_id?: string | null;
          body: string;
          conversation_id: string;
          created_at?: string;
          id?: string;
          tenant_id: string;
        };
        Update: {
          author_user_id?: string | null;
          body?: string;
          conversation_id?: string;
          created_at?: string;
          id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "internal_notes_tenant_id_conversation_id_fkey";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "internal_notes_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      inventory: {
        Row: {
          id: string;
          on_hand: number;
          product_id: string;
          reserved: number;
          tenant_id: string;
          updated_at: string;
          variant_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          id?: string;
          on_hand?: number;
          product_id: string;
          reserved?: number;
          tenant_id: string;
          updated_at?: string;
          variant_id?: string | null;
        };
        Update: {
          id?: string;
          on_hand?: number;
          product_id?: string;
          reserved?: number;
          tenant_id?: string;
          updated_at?: string;
          variant_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "inventory_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "inventory_tenant_id_product_id_fkey";
            columns: ["tenant_id", "product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "inventory_tenant_id_variant_id_fkey";
            columns: ["tenant_id", "variant_id"];
            isOneToOne: false;
            referencedRelation: "product_variants";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      inventory_movements: {
        Row: {
          actor_user_id: string | null;
          created_at: string;
          delta_on_hand: number;
          delta_reserved: number;
          id: string;
          inventory_id: string;
          kind: string;
          order_id: string | null;
          reason: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          actor_user_id?: string | null;
          created_at?: string;
          delta_on_hand?: number;
          delta_reserved?: number;
          id?: string;
          inventory_id: string;
          kind: string;
          order_id?: string | null;
          reason?: string | null;
          tenant_id: string;
        };
        Update: {
          actor_user_id?: string | null;
          created_at?: string;
          delta_on_hand?: number;
          delta_reserved?: number;
          id?: string;
          inventory_id?: string;
          kind?: string;
          order_id?: string | null;
          reason?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "inventory_movements_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "inventory_movements_tenant_id_inventory_id_fkey";
            columns: ["tenant_id", "inventory_id"];
            isOneToOne: false;
            referencedRelation: "inventory";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      keyword_rules: {
        Row: {
          action: string;
          created_at: string;
          created_by: string | null;
          enabled: boolean;
          id: string;
          keywords: string[];
          name: string;
          position: number;
          reply: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          created_at?: string;
          created_by?: string | null;
          enabled?: boolean;
          id?: string;
          keywords: string[];
          name: string;
          position?: number;
          reply?: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          action?: string;
          created_at?: string;
          created_by?: string | null;
          enabled?: boolean;
          id?: string;
          keywords?: string[];
          name?: string;
          position?: number;
          reply?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "keyword_rules_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      knowledge_chunks: {
        Row: {
          content: string;
          content_tsv: unknown;
          created_at: string;
          document_id: string;
          embedding: string;
          id: string;
          location: string | null;
          ordinal: number;
          source_id: string;
          tenant_id: string;
          title: string | null;
          tokens: number;
        };
        ComputedFields: never;
        Insert: {
          content: string;
          content_tsv?: never;
          created_at?: string;
          document_id: string;
          embedding: string;
          id?: string;
          location?: string | null;
          ordinal: number;
          source_id: string;
          tenant_id: string;
          title?: string | null;
          tokens: number;
        };
        Update: {
          content?: string;
          content_tsv?: never;
          created_at?: string;
          document_id?: string;
          embedding?: string;
          id?: string;
          location?: string | null;
          ordinal?: number;
          source_id?: string;
          tenant_id?: string;
          title?: string | null;
          tokens?: number;
        };
        Relationships: [
          {
            foreignKeyName: "knowledge_chunks_tenant_id_document_id_fkey";
            columns: ["tenant_id", "document_id"];
            isOneToOne: false;
            referencedRelation: "knowledge_documents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "knowledge_chunks_tenant_id_source_id_fkey";
            columns: ["tenant_id", "source_id"];
            isOneToOne: false;
            referencedRelation: "knowledge_sources";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      knowledge_documents: {
        Row: {
          char_count: number;
          created_at: string;
          id: string;
          ordinal: number;
          revision: number;
          source_id: string;
          tenant_id: string;
          title: string;
          url: string | null;
        };
        ComputedFields: never;
        Insert: {
          char_count?: number;
          created_at?: string;
          id?: string;
          ordinal: number;
          revision: number;
          source_id: string;
          tenant_id: string;
          title: string;
          url?: string | null;
        };
        Update: {
          char_count?: number;
          created_at?: string;
          id?: string;
          ordinal?: number;
          revision?: number;
          source_id?: string;
          tenant_id?: string;
          title?: string;
          url?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "knowledge_documents_tenant_id_source_id_fkey";
            columns: ["tenant_id", "source_id"];
            isOneToOne: false;
            referencedRelation: "knowledge_sources";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      knowledge_sources: {
        Row: {
          attempts: number;
          chunk_count: number;
          crawl_max_pages: number | null;
          created_at: string;
          created_by: string | null;
          document_count: number;
          embedding_model: string | null;
          embedding_tokens: number;
          error_code: string | null;
          error_message: string | null;
          faq_answer: string | null;
          faq_question: string | null;
          file_kind: string | null;
          file_name: string | null;
          file_path: string | null;
          file_sha256: string | null;
          file_size: number | null;
          id: string;
          indexed_revision: number | null;
          last_indexed_at: string | null;
          processing_started_at: string | null;
          queued_at: string;
          revision: number;
          scan_status: string | null;
          status: string;
          tenant_id: string;
          text_body: string | null;
          title: string;
          type: string;
          updated_at: string;
          url: string | null;
          warnings: NonNullable<Json>;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number;
          chunk_count?: number;
          crawl_max_pages?: number | null;
          created_at?: string;
          created_by?: string | null;
          document_count?: number;
          embedding_model?: string | null;
          embedding_tokens?: number;
          error_code?: string | null;
          error_message?: string | null;
          faq_answer?: string | null;
          faq_question?: string | null;
          file_kind?: string | null;
          file_name?: string | null;
          file_path?: string | null;
          file_sha256?: string | null;
          file_size?: number | null;
          id?: string;
          indexed_revision?: number | null;
          last_indexed_at?: string | null;
          processing_started_at?: string | null;
          queued_at?: string;
          revision?: number;
          scan_status?: string | null;
          status?: string;
          tenant_id: string;
          text_body?: string | null;
          title: string;
          type: string;
          updated_at?: string;
          url?: string | null;
          warnings?: NonNullable<Json>;
        };
        Update: {
          attempts?: number;
          chunk_count?: number;
          crawl_max_pages?: number | null;
          created_at?: string;
          created_by?: string | null;
          document_count?: number;
          embedding_model?: string | null;
          embedding_tokens?: number;
          error_code?: string | null;
          error_message?: string | null;
          faq_answer?: string | null;
          faq_question?: string | null;
          file_kind?: string | null;
          file_name?: string | null;
          file_path?: string | null;
          file_sha256?: string | null;
          file_size?: number | null;
          id?: string;
          indexed_revision?: number | null;
          last_indexed_at?: string | null;
          processing_started_at?: string | null;
          queued_at?: string;
          revision?: number;
          scan_status?: string | null;
          status?: string;
          tenant_id?: string;
          text_body?: string | null;
          title?: string;
          type?: string;
          updated_at?: string;
          url?: string | null;
          warnings?: NonNullable<Json>;
        };
        Relationships: [
          {
            foreignKeyName: "knowledge_sources_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      knowledge_storage_cleanup: {
        Row: {
          attempts: number;
          created_at: string;
          id: string;
          object_path: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number;
          created_at?: string;
          id?: string;
          object_path: string;
          tenant_id: string;
        };
        Update: {
          attempts?: number;
          created_at?: string;
          id?: string;
          object_path?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "knowledge_storage_cleanup_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      leads: {
        Row: {
          answers: NonNullable<Json>;
          capture_status: string;
          capture_step: number;
          completed_at: string | null;
          contact_id: string;
          conversation_id: string | null;
          created_at: string;
          fields: NonNullable<Json>;
          id: string;
          invalid_attempts: number;
          started_at: string;
          status: string;
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          answers?: NonNullable<Json>;
          capture_status?: string;
          capture_step?: number;
          completed_at?: string | null;
          contact_id: string;
          conversation_id?: string | null;
          created_at?: string;
          fields?: NonNullable<Json>;
          id?: string;
          invalid_attempts?: number;
          started_at?: string;
          status?: string;
          tenant_id: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          answers?: NonNullable<Json>;
          capture_status?: string;
          capture_step?: number;
          completed_at?: string | null;
          contact_id?: string;
          conversation_id?: string | null;
          created_at?: string;
          fields?: NonNullable<Json>;
          id?: string;
          invalid_attempts?: number;
          started_at?: string;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "leads_tenant_id_contact_id_fkey";
            columns: ["tenant_id", "contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "leads_tenant_id_conversation_id_fkey";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "leads_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      message_status_events: {
        Row: {
          created_at: string;
          error_code: string | null;
          error_title: string | null;
          id: string;
          occurred_at: string;
          status: string;
          tenant_id: string;
          wa_message_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          error_code?: string | null;
          error_title?: string | null;
          id?: string;
          occurred_at: string;
          status: string;
          tenant_id: string;
          wa_message_id: string;
        };
        Update: {
          created_at?: string;
          error_code?: string | null;
          error_title?: string | null;
          id?: string;
          occurred_at?: string;
          status?: string;
          tenant_id?: string;
          wa_message_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "message_status_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      messages: {
        Row: {
          ai_assist: boolean;
          attempts: number;
          body: string | null;
          conversation_id: string;
          conversation_version: number | null;
          created_at: string;
          direction: string;
          error_code: string | null;
          error_title: string | null;
          id: string;
          media: Json | null;
          occurred_at: string;
          purpose: string | null;
          sent_by_user_id: string | null;
          source: string;
          status: string;
          template: Json | null;
          tenant_id: string;
          type: string;
          updated_at: string;
          wa_message_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          ai_assist?: boolean;
          attempts?: number;
          body?: string | null;
          conversation_id: string;
          conversation_version?: number | null;
          created_at?: string;
          direction: string;
          error_code?: string | null;
          error_title?: string | null;
          id?: string;
          media?: Json | null;
          occurred_at?: string;
          purpose?: string | null;
          sent_by_user_id?: string | null;
          source: string;
          status: string;
          template?: Json | null;
          tenant_id: string;
          type?: string;
          updated_at?: string;
          wa_message_id?: string | null;
        };
        Update: {
          ai_assist?: boolean;
          attempts?: number;
          body?: string | null;
          conversation_id?: string;
          conversation_version?: number | null;
          created_at?: string;
          direction?: string;
          error_code?: string | null;
          error_title?: string | null;
          id?: string;
          media?: Json | null;
          occurred_at?: string;
          purpose?: string | null;
          sent_by_user_id?: string | null;
          source?: string;
          status?: string;
          template?: Json | null;
          tenant_id?: string;
          type?: string;
          updated_at?: string;
          wa_message_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "messages_tenant_id_conversation_id_fkey";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "messages_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      meta_signup_sessions: {
        Row: {
          consumed_at: string | null;
          created_at: string;
          expires_at: string;
          id: string;
          state_hash: string;
          tenant_id: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          consumed_at?: string | null;
          created_at?: string;
          expires_at: string;
          id?: string;
          state_hash: string;
          tenant_id: string;
          user_id: string;
        };
        Update: {
          consumed_at?: string | null;
          created_at?: string;
          expires_at?: string;
          id?: string;
          state_hash?: string;
          tenant_id?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "meta_signup_sessions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      onboarding_progress: {
        Row: {
          completed_at: string | null;
          completed_by: string | null;
          step: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          completed_at?: string | null;
          completed_by?: string | null;
          step: string;
          tenant_id: string;
        };
        Update: {
          completed_at?: string | null;
          completed_by?: string | null;
          step?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "onboarding_progress_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      order_customer_messages: {
        Row: {
          created_at: string;
          id: string;
          message_id: string | null;
          order_id: string;
          processed_at: string | null;
          reason: string | null;
          state: string;
          status: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          message_id?: string | null;
          order_id: string;
          processed_at?: string | null;
          reason?: string | null;
          state?: string;
          status: string;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          message_id?: string | null;
          order_id?: string;
          processed_at?: string | null;
          reason?: string | null;
          state?: string;
          status?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "order_customer_messages_message_id_fkey";
            columns: ["message_id"];
            isOneToOne: false;
            referencedRelation: "messages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_customer_messages_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_customer_messages_tenant_id_order_id_fkey";
            columns: ["tenant_id", "order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      order_drafts: {
        Row: {
          address: NonNullable<Json>;
          conversation_id: string;
          created_at: string;
          customer_name: string;
          draft_id: string;
          expires_at: string;
          items: NonNullable<Json>;
          note: string | null;
          tenant_id: string;
          total: number;
          zone_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          address?: NonNullable<Json>;
          conversation_id: string;
          created_at?: string;
          customer_name: string;
          draft_id?: string;
          expires_at?: string;
          items: NonNullable<Json>;
          note?: string | null;
          tenant_id: string;
          total: number;
          zone_id?: string | null;
        };
        Update: {
          address?: NonNullable<Json>;
          conversation_id?: string;
          created_at?: string;
          customer_name?: string;
          draft_id?: string;
          expires_at?: string;
          items?: NonNullable<Json>;
          note?: string | null;
          tenant_id?: string;
          total?: number;
          zone_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "order_drafts_conversation_id_fkey";
            columns: ["conversation_id"];
            isOneToOne: true;
            referencedRelation: "conversations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_drafts_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      order_items: {
        Row: {
          discount_amount: number;
          id: string;
          inventory_id: string | null;
          line_total: number;
          order_id: string;
          position: number;
          product_id: string | null;
          product_name_snapshot: string;
          quantity: number;
          returned_quantity: number;
          sku_snapshot: string | null;
          tenant_id: string;
          unit_price: number;
          variant_id: string | null;
          variant_snapshot: string | null;
        };
        ComputedFields: never;
        Insert: {
          discount_amount?: number;
          id?: string;
          inventory_id?: string | null;
          line_total: number;
          order_id: string;
          position?: number;
          product_id?: string | null;
          product_name_snapshot: string;
          quantity: number;
          returned_quantity?: number;
          sku_snapshot?: string | null;
          tenant_id: string;
          unit_price: number;
          variant_id?: string | null;
          variant_snapshot?: string | null;
        };
        Update: {
          discount_amount?: number;
          id?: string;
          inventory_id?: string | null;
          line_total?: number;
          order_id?: string;
          position?: number;
          product_id?: string | null;
          product_name_snapshot?: string;
          quantity?: number;
          returned_quantity?: number;
          sku_snapshot?: string | null;
          tenant_id?: string;
          unit_price?: number;
          variant_id?: string | null;
          variant_snapshot?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "order_items_inventory_id_fkey";
            columns: ["inventory_id"];
            isOneToOne: false;
            referencedRelation: "inventory";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_items_product_id_fkey";
            columns: ["product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_items_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_items_tenant_id_order_id_fkey";
            columns: ["tenant_id", "order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "order_items_variant_id_fkey";
            columns: ["variant_id"];
            isOneToOne: false;
            referencedRelation: "product_variants";
            referencedColumns: ["id"];
          },
        ];
      };
      order_payments: {
        Row: {
          amount: number;
          created_at: string;
          id: string;
          method: string;
          note: string | null;
          order_id: string;
          provider: string | null;
          provider_reference: string | null;
          recorded_by: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount: number;
          created_at?: string;
          id?: string;
          method: string;
          note?: string | null;
          order_id: string;
          provider?: string | null;
          provider_reference?: string | null;
          recorded_by?: string | null;
          tenant_id: string;
        };
        Update: {
          amount?: number;
          created_at?: string;
          id?: string;
          method?: string;
          note?: string | null;
          order_id?: string;
          provider?: string | null;
          provider_reference?: string | null;
          recorded_by?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "order_payments_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_payments_tenant_id_order_id_fkey";
            columns: ["tenant_id", "order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      order_refunds: {
        Row: {
          amount: number;
          created_at: string;
          id: string;
          method: string;
          order_id: string;
          reason: string;
          recorded_by: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount: number;
          created_at?: string;
          id?: string;
          method: string;
          order_id: string;
          reason: string;
          recorded_by?: string | null;
          tenant_id: string;
        };
        Update: {
          amount?: number;
          created_at?: string;
          id?: string;
          method?: string;
          order_id?: string;
          reason?: string;
          recorded_by?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "order_refunds_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_refunds_tenant_id_order_id_fkey";
            columns: ["tenant_id", "order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      order_return_items: {
        Row: {
          id: string;
          order_item_id: string;
          quantity: number;
          return_id: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          id?: string;
          order_item_id: string;
          quantity: number;
          return_id: string;
          tenant_id: string;
        };
        Update: {
          id?: string;
          order_item_id?: string;
          quantity?: number;
          return_id?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "order_return_items_order_item_id_fkey";
            columns: ["order_item_id"];
            isOneToOne: false;
            referencedRelation: "order_items";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_return_items_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_return_items_tenant_id_return_id_fkey";
            columns: ["tenant_id", "return_id"];
            isOneToOne: false;
            referencedRelation: "order_returns";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      order_returns: {
        Row: {
          created_at: string;
          created_by: string | null;
          id: string;
          order_id: string;
          reason: string;
          restocked: boolean;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          order_id: string;
          reason: string;
          restocked: boolean;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          order_id?: string;
          reason?: string;
          restocked?: boolean;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "order_returns_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_returns_tenant_id_order_id_fkey";
            columns: ["tenant_id", "order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      order_status_history: {
        Row: {
          actor_type: string;
          actor_user_id: string | null;
          created_at: string;
          from_status: string | null;
          id: string;
          order_id: string;
          reason: string | null;
          tenant_id: string;
          to_status: string;
        };
        ComputedFields: never;
        Insert: {
          actor_type?: string;
          actor_user_id?: string | null;
          created_at?: string;
          from_status?: string | null;
          id?: string;
          order_id: string;
          reason?: string | null;
          tenant_id: string;
          to_status: string;
        };
        Update: {
          actor_type?: string;
          actor_user_id?: string | null;
          created_at?: string;
          from_status?: string | null;
          id?: string;
          order_id?: string;
          reason?: string | null;
          tenant_id?: string;
          to_status?: string;
        };
        Relationships: [
          {
            foreignKeyName: "order_status_history_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "order_status_history_tenant_id_order_id_fkey";
            columns: ["tenant_id", "order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      orders: {
        Row: {
          amount_paid: number;
          amount_refunded: number;
          cancel_reason: string | null;
          cancelled_at: string | null;
          confirmed_at: string | null;
          conversation_id: string | null;
          created_at: string;
          created_by: string | null;
          currency: string;
          customer_id: string | null;
          customer_note: string | null;
          customer_snapshot: NonNullable<Json>;
          delivery_address_snapshot: NonNullable<Json>;
          delivery_fee: number;
          delivery_snapshot: NonNullable<Json>;
          delivery_zone_id: string | null;
          details_edited_at: string | null;
          discount_total: number;
          fulfillment_status: string;
          grand_total: number;
          id: string;
          idempotency_key: string;
          internal_note: string | null;
          items_edited_at: string | null;
          order_number: string;
          order_status: string;
          payment_method: string;
          payment_status: string;
          source: string;
          stock_state: string;
          subtotal: number;
          tax_total: number;
          tenant_id: string;
          tracking_token: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount_paid?: number;
          amount_refunded?: number;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          confirmed_at?: string | null;
          conversation_id?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency: string;
          customer_id?: string | null;
          customer_note?: string | null;
          customer_snapshot?: NonNullable<Json>;
          delivery_address_snapshot?: NonNullable<Json>;
          delivery_fee?: number;
          delivery_snapshot?: NonNullable<Json>;
          delivery_zone_id?: string | null;
          details_edited_at?: string | null;
          discount_total?: number;
          fulfillment_status?: string;
          grand_total: number;
          id?: string;
          idempotency_key: string;
          internal_note?: string | null;
          items_edited_at?: string | null;
          order_number: string;
          order_status?: string;
          payment_method: string;
          payment_status?: string;
          source: string;
          stock_state?: string;
          subtotal: number;
          tax_total?: number;
          tenant_id: string;
          tracking_token: string;
          updated_at?: string;
        };
        Update: {
          amount_paid?: number;
          amount_refunded?: number;
          cancel_reason?: string | null;
          cancelled_at?: string | null;
          confirmed_at?: string | null;
          conversation_id?: string | null;
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          customer_id?: string | null;
          customer_note?: string | null;
          customer_snapshot?: NonNullable<Json>;
          delivery_address_snapshot?: NonNullable<Json>;
          delivery_fee?: number;
          delivery_snapshot?: NonNullable<Json>;
          delivery_zone_id?: string | null;
          details_edited_at?: string | null;
          discount_total?: number;
          fulfillment_status?: string;
          grand_total?: number;
          id?: string;
          idempotency_key?: string;
          internal_note?: string | null;
          items_edited_at?: string | null;
          order_number?: string;
          order_status?: string;
          payment_method?: string;
          payment_status?: string;
          source?: string;
          stock_state?: string;
          subtotal?: number;
          tax_total?: number;
          tenant_id?: string;
          tracking_token?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "orders_conversation_id_fkey";
            columns: ["conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_delivery_zone_id_fkey";
            columns: ["delivery_zone_id"];
            isOneToOne: false;
            referencedRelation: "delivery_zones";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "orders_tenant_id_customer_id_fkey";
            columns: ["tenant_id", "customer_id"];
            isOneToOne: false;
            referencedRelation: "customers";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "orders_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      owner_notification_settings: {
        Row: {
          consent_at: string | null;
          consent_by: string | null;
          created_at: string;
          enabled: boolean;
          notify_conversation_summary: boolean;
          notify_customer_details: boolean;
          notify_human_handover: boolean;
          notify_last_customer_message: boolean;
          notify_new_orders: boolean;
          notify_order_status_changes: boolean;
          notify_urgent_messages: boolean;
          phone_e164: string | null;
          recipient_lid: string | null;
          tenant_id: string;
          updated_at: string;
          updated_by: string | null;
          verified_at: string | null;
          verify_attempts: number;
          verify_code_hash: string | null;
          verify_expires_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          consent_at?: string | null;
          consent_by?: string | null;
          created_at?: string;
          enabled?: boolean;
          notify_conversation_summary?: boolean;
          notify_customer_details?: boolean;
          notify_human_handover?: boolean;
          notify_last_customer_message?: boolean;
          notify_new_orders?: boolean;
          notify_order_status_changes?: boolean;
          notify_urgent_messages?: boolean;
          phone_e164?: string | null;
          recipient_lid?: string | null;
          tenant_id: string;
          updated_at?: string;
          updated_by?: string | null;
          verified_at?: string | null;
          verify_attempts?: number;
          verify_code_hash?: string | null;
          verify_expires_at?: string | null;
        };
        Update: {
          consent_at?: string | null;
          consent_by?: string | null;
          created_at?: string;
          enabled?: boolean;
          notify_conversation_summary?: boolean;
          notify_customer_details?: boolean;
          notify_human_handover?: boolean;
          notify_last_customer_message?: boolean;
          notify_new_orders?: boolean;
          notify_order_status_changes?: boolean;
          notify_urgent_messages?: boolean;
          phone_e164?: string | null;
          recipient_lid?: string | null;
          tenant_id?: string;
          updated_at?: string;
          updated_by?: string | null;
          verified_at?: string | null;
          verify_attempts?: number;
          verify_code_hash?: string | null;
          verify_expires_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "owner_notification_settings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      owner_notifications: {
        Row: {
          attempt_count: number;
          connection_id: string | null;
          conversation_id: string | null;
          created_at: string;
          event_key: string;
          event_type: string;
          id: string;
          last_error: string | null;
          payload: NonNullable<Json>;
          provider_message_id: string | null;
          recipient: string;
          sent_at: string | null;
          status: string;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          attempt_count?: number;
          connection_id?: string | null;
          conversation_id?: string | null;
          created_at?: string;
          event_key: string;
          event_type: string;
          id?: string;
          last_error?: string | null;
          payload?: NonNullable<Json>;
          provider_message_id?: string | null;
          recipient: string;
          sent_at?: string | null;
          status?: string;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          attempt_count?: number;
          connection_id?: string | null;
          conversation_id?: string | null;
          created_at?: string;
          event_key?: string;
          event_type?: string;
          id?: string;
          last_error?: string | null;
          payload?: NonNullable<Json>;
          provider_message_id?: string | null;
          recipient?: string;
          sent_at?: string | null;
          status?: string;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "owner_notifications_connection_id_fkey";
            columns: ["connection_id"];
            isOneToOne: false;
            referencedRelation: "whatsapp_connections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "owner_notifications_conversation_id_fkey";
            columns: ["conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "owner_notifications_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      payment_events: {
        Row: {
          amount_minor: number | null;
          currency: string | null;
          id: string;
          invoice_id: string | null;
          note: string | null;
          provider: string;
          provider_event_id: string;
          received_at: string;
          recorded_by: string | null;
          reference: string | null;
          result: string;
          tenant_id: string | null;
          type: string;
          verification: string;
        };
        ComputedFields: never;
        Insert: {
          amount_minor?: number | null;
          currency?: string | null;
          id?: string;
          invoice_id?: string | null;
          note?: string | null;
          provider: string;
          provider_event_id: string;
          received_at?: string;
          recorded_by?: string | null;
          reference?: string | null;
          result: string;
          tenant_id?: string | null;
          type: string;
          verification: string;
        };
        Update: {
          amount_minor?: number | null;
          currency?: string | null;
          id?: string;
          invoice_id?: string | null;
          note?: string | null;
          provider?: string;
          provider_event_id?: string;
          received_at?: string;
          recorded_by?: string | null;
          reference?: string | null;
          result?: string;
          tenant_id?: string | null;
          type?: string;
          verification?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_events_invoice_id_fkey";
            columns: ["invoice_id"];
            isOneToOne: false;
            referencedRelation: "billing_invoices";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "payment_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      plans: {
        Row: {
          billing_interval: string;
          created_at: string;
          currency: string;
          description: string;
          id: string;
          is_active: boolean;
          is_default: boolean;
          is_public: boolean;
          max_ai_replies_month: number | null;
          max_ai_tokens_month: number | null;
          max_knowledge_sources: number | null;
          max_seats: number | null;
          max_storage_mb: number | null;
          name: string;
          position: number;
          price_minor: number;
          trial_days: number;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          billing_interval?: string;
          created_at?: string;
          currency?: string;
          description?: string;
          id: string;
          is_active?: boolean;
          is_default?: boolean;
          is_public?: boolean;
          max_ai_replies_month?: number | null;
          max_ai_tokens_month?: number | null;
          max_knowledge_sources?: number | null;
          max_seats?: number | null;
          max_storage_mb?: number | null;
          name: string;
          position?: number;
          price_minor?: number;
          trial_days?: number;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          billing_interval?: string;
          created_at?: string;
          currency?: string;
          description?: string;
          id?: string;
          is_active?: boolean;
          is_default?: boolean;
          is_public?: boolean;
          max_ai_replies_month?: number | null;
          max_ai_tokens_month?: number | null;
          max_knowledge_sources?: number | null;
          max_seats?: number | null;
          max_storage_mb?: number | null;
          name?: string;
          position?: number;
          price_minor?: number;
          trial_days?: number;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      platform_admins: {
        Row: {
          created_at: string;
          role: Database["public"]["Enums"]["platform_role"];
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          role: Database["public"]["Enums"]["platform_role"];
          user_id: string;
        };
        Update: {
          created_at?: string;
          role?: Database["public"]["Enums"]["platform_role"];
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "platform_admins_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      platform_ai_settings: {
        Row: {
          config: Json | null;
          id: boolean;
          instructions: string;
          updated_at: string;
          updated_by: string | null;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          config?: Json | null;
          id?: boolean;
          instructions?: string;
          updated_at?: string;
          updated_by?: string | null;
          version?: number;
        };
        Update: {
          config?: Json | null;
          id?: boolean;
          instructions?: string;
          updated_at?: string;
          updated_by?: string | null;
          version?: number;
        };
        Relationships: [];
      };
      product_categories: {
        Row: {
          created_at: string;
          id: string;
          name: string;
          position: number;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          name: string;
          position?: number;
          tenant_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          name?: string;
          position?: number;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "product_categories_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      product_images: {
        Row: {
          alt: string;
          created_at: string;
          id: string;
          position: number;
          product_id: string;
          storage_path: string;
          tenant_id: string;
          variant_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          alt?: string;
          created_at?: string;
          id?: string;
          position?: number;
          product_id: string;
          storage_path: string;
          tenant_id: string;
          variant_id?: string | null;
        };
        Update: {
          alt?: string;
          created_at?: string;
          id?: string;
          position?: number;
          product_id?: string;
          storage_path?: string;
          tenant_id?: string;
          variant_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "product_images_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "product_images_tenant_id_product_id_fkey";
            columns: ["tenant_id", "product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "product_images_tenant_id_variant_id_fkey";
            columns: ["tenant_id", "variant_id"];
            isOneToOne: false;
            referencedRelation: "product_variants";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      product_variants: {
        Row: {
          active: boolean;
          created_at: string;
          id: string;
          name: string;
          options: NonNullable<Json>;
          position: number;
          price_override: number | null;
          product_id: string;
          sku: string | null;
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          created_at?: string;
          id?: string;
          name: string;
          options?: NonNullable<Json>;
          position?: number;
          price_override?: number | null;
          product_id: string;
          sku?: string | null;
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          created_at?: string;
          id?: string;
          name?: string;
          options?: NonNullable<Json>;
          position?: number;
          price_override?: number | null;
          product_id?: string;
          sku?: string | null;
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "product_variants_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "product_variants_tenant_id_product_id_fkey";
            columns: ["tenant_id", "product_id"];
            isOneToOne: false;
            referencedRelation: "products";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      products: {
        Row: {
          category_id: string | null;
          compare_at_price: number | null;
          cost_price: number | null;
          created_at: string;
          created_by: string | null;
          description: string;
          featured: boolean;
          id: string;
          low_stock_threshold: number;
          name: string;
          price: number;
          sku: string | null;
          status: string;
          tenant_id: string;
          track_inventory: boolean;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          category_id?: string | null;
          compare_at_price?: number | null;
          cost_price?: number | null;
          created_at?: string;
          created_by?: string | null;
          description?: string;
          featured?: boolean;
          id?: string;
          low_stock_threshold?: number;
          name: string;
          price: number;
          sku?: string | null;
          status?: string;
          tenant_id: string;
          track_inventory?: boolean;
          updated_at?: string;
        };
        Update: {
          category_id?: string | null;
          compare_at_price?: number | null;
          cost_price?: number | null;
          created_at?: string;
          created_by?: string | null;
          description?: string;
          featured?: boolean;
          id?: string;
          low_stock_threshold?: number;
          name?: string;
          price?: number;
          sku?: string | null;
          status?: string;
          tenant_id?: string;
          track_inventory?: boolean;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "products_tenant_id_category_id_fkey";
            columns: ["tenant_id", "category_id"];
            isOneToOne: false;
            referencedRelation: "product_categories";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "products_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      profiles: {
        Row: {
          created_at: string;
          display_name: string;
          email: string;
          id: string;
          locale: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          display_name?: string;
          email: string;
          id: string;
          locale?: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          display_name?: string;
          email?: string;
          id?: string;
          locale?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      sales_invoices: {
        Row: {
          id: string;
          invoice_number: string;
          issued_at: string;
          issued_by: string | null;
          order_id: string;
          seller_snapshot: NonNullable<Json>;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          id?: string;
          invoice_number: string;
          issued_at?: string;
          issued_by?: string | null;
          order_id: string;
          seller_snapshot?: NonNullable<Json>;
          tenant_id: string;
        };
        Update: {
          id?: string;
          invoice_number?: string;
          issued_at?: string;
          issued_by?: string | null;
          order_id?: string;
          seller_snapshot?: NonNullable<Json>;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "sales_invoices_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "sales_invoices_tenant_id_order_id_fkey";
            columns: ["tenant_id", "order_id"];
            isOneToOne: false;
            referencedRelation: "orders";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      scheduled_messages: {
        Row: {
          body: string;
          cancel_on_reply: boolean;
          cancelled_by: string | null;
          contact_id: string;
          conversation_id: string;
          created_at: string;
          created_by: string | null;
          id: string;
          kind: string;
          message_id: string | null;
          processed_at: string | null;
          reason: string | null;
          request_key: string;
          send_at: string;
          status: string;
          template_id: string | null;
          template_params: string[];
          tenant_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          body: string;
          cancel_on_reply?: boolean;
          cancelled_by?: string | null;
          contact_id: string;
          conversation_id: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          kind: string;
          message_id?: string | null;
          processed_at?: string | null;
          reason?: string | null;
          request_key: string;
          send_at: string;
          status?: string;
          template_id?: string | null;
          template_params?: string[];
          tenant_id: string;
          updated_at?: string;
        };
        Update: {
          body?: string;
          cancel_on_reply?: boolean;
          cancelled_by?: string | null;
          contact_id?: string;
          conversation_id?: string;
          created_at?: string;
          created_by?: string | null;
          id?: string;
          kind?: string;
          message_id?: string | null;
          processed_at?: string | null;
          reason?: string | null;
          request_key?: string;
          send_at?: string;
          status?: string;
          template_id?: string | null;
          template_params?: string[];
          tenant_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "scheduled_messages_tenant_id_contact_id_fkey";
            columns: ["tenant_id", "contact_id"];
            isOneToOne: false;
            referencedRelation: "contacts";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "scheduled_messages_tenant_id_conversation_id_fkey";
            columns: ["tenant_id", "conversation_id"];
            isOneToOne: false;
            referencedRelation: "conversations";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "scheduled_messages_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "scheduled_messages_tenant_id_template_id_fkey";
            columns: ["tenant_id", "template_id"];
            isOneToOne: false;
            referencedRelation: "whatsapp_templates";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      stores: {
        Row: {
          address: string | null;
          assistant_orders_enabled: boolean;
          business_category: string | null;
          cod_enabled: boolean;
          contact_email: string | null;
          contact_phone: string | null;
          created_at: string;
          currency: string;
          customer_order_messages_enabled: boolean;
          description: string;
          invoice_prefix: string;
          name: string;
          next_invoice_no: number;
          next_order_no: number;
          online_payment_enabled: boolean;
          order_prefix: string;
          published: boolean;
          slug: string;
          social_links: NonNullable<Json>;
          tenant_id: string;
          updated_at: string;
          website: string | null;
        };
        ComputedFields: never;
        Insert: {
          address?: string | null;
          assistant_orders_enabled?: boolean;
          business_category?: string | null;
          cod_enabled?: boolean;
          contact_email?: string | null;
          contact_phone?: string | null;
          created_at?: string;
          currency?: string;
          customer_order_messages_enabled?: boolean;
          description?: string;
          invoice_prefix?: string;
          name: string;
          next_invoice_no?: number;
          next_order_no?: number;
          online_payment_enabled?: boolean;
          order_prefix?: string;
          published?: boolean;
          slug: string;
          social_links?: NonNullable<Json>;
          tenant_id: string;
          updated_at?: string;
          website?: string | null;
        };
        Update: {
          address?: string | null;
          assistant_orders_enabled?: boolean;
          business_category?: string | null;
          cod_enabled?: boolean;
          contact_email?: string | null;
          contact_phone?: string | null;
          created_at?: string;
          currency?: string;
          customer_order_messages_enabled?: boolean;
          description?: string;
          invoice_prefix?: string;
          name?: string;
          next_invoice_no?: number;
          next_order_no?: number;
          online_payment_enabled?: boolean;
          order_prefix?: string;
          published?: boolean;
          slug?: string;
          social_links?: NonNullable<Json>;
          tenant_id?: string;
          updated_at?: string;
          website?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "stores_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      subscriptions: {
        Row: {
          cancel_at_period_end: boolean;
          canceled_at: string | null;
          created_at: string;
          current_period_end: string | null;
          current_period_start: string | null;
          id: string;
          plan_id: string;
          provider: string;
          provider_customer_ref: string | null;
          provider_subscription_ref: string | null;
          status: string;
          tenant_id: string;
          trial_ends_at: string | null;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          cancel_at_period_end?: boolean;
          canceled_at?: string | null;
          created_at?: string;
          current_period_end?: string | null;
          current_period_start?: string | null;
          id?: string;
          plan_id: string;
          provider?: string;
          provider_customer_ref?: string | null;
          provider_subscription_ref?: string | null;
          status: string;
          tenant_id: string;
          trial_ends_at?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          cancel_at_period_end?: boolean;
          canceled_at?: string | null;
          created_at?: string;
          current_period_end?: string | null;
          current_period_start?: string | null;
          id?: string;
          plan_id?: string;
          provider?: string;
          provider_customer_ref?: string | null;
          provider_subscription_ref?: string | null;
          status?: string;
          tenant_id?: string;
          trial_ends_at?: string | null;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "subscriptions_plan_id_fkey";
            columns: ["plan_id"];
            isOneToOne: false;
            referencedRelation: "plans";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "subscriptions_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      support_access_grants: {
        Row: {
          access_level: string;
          admin_user_id: string;
          created_at: string;
          created_by: string | null;
          expires_at: string;
          id: string;
          reason: string;
          revoked_at: string | null;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          access_level?: string;
          admin_user_id: string;
          created_at?: string;
          created_by?: string | null;
          expires_at: string;
          id?: string;
          reason: string;
          revoked_at?: string | null;
          tenant_id: string;
        };
        Update: {
          access_level?: string;
          admin_user_id?: string;
          created_at?: string;
          created_by?: string | null;
          expires_at?: string;
          id?: string;
          reason?: string;
          revoked_at?: string | null;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "support_access_grants_admin_user_id_fkey";
            columns: ["admin_user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "support_access_grants_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      system_alerts: {
        Row: {
          details: NonNullable<Json>;
          id: string;
          key: string;
          last_seen_at: string;
          message: string;
          opened_at: string;
          resolved_at: string | null;
          severity: string;
        };
        ComputedFields: never;
        Insert: {
          details?: NonNullable<Json>;
          id?: string;
          key: string;
          last_seen_at?: string;
          message: string;
          opened_at?: string;
          resolved_at?: string | null;
          severity: string;
        };
        Update: {
          details?: NonNullable<Json>;
          id?: string;
          key?: string;
          last_seen_at?: string;
          message?: string;
          opened_at?: string;
          resolved_at?: string | null;
          severity?: string;
        };
        Relationships: [];
      };
      tenant_invitations: {
        Row: {
          accepted_at: string | null;
          accepted_by: string | null;
          created_at: string;
          email: string;
          expires_at: string;
          id: string;
          invited_by: string | null;
          revoked_at: string | null;
          role: Database["public"]["Enums"]["tenant_role"];
          tenant_id: string;
          token_hash: string;
        };
        ComputedFields: never;
        Insert: {
          accepted_at?: string | null;
          accepted_by?: string | null;
          created_at?: string;
          email: string;
          expires_at: string;
          id?: string;
          invited_by?: string | null;
          revoked_at?: string | null;
          role: Database["public"]["Enums"]["tenant_role"];
          tenant_id: string;
          token_hash: string;
        };
        Update: {
          accepted_at?: string | null;
          accepted_by?: string | null;
          created_at?: string;
          email?: string;
          expires_at?: string;
          id?: string;
          invited_by?: string | null;
          revoked_at?: string | null;
          role?: Database["public"]["Enums"]["tenant_role"];
          tenant_id?: string;
          token_hash?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tenant_invitations_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      tenant_memberships: {
        Row: {
          created_at: string;
          id: string;
          invited_by: string | null;
          role: Database["public"]["Enums"]["tenant_role"];
          tenant_id: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          invited_by?: string | null;
          role: Database["public"]["Enums"]["tenant_role"];
          tenant_id: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          invited_by?: string | null;
          role?: Database["public"]["Enums"]["tenant_role"];
          tenant_id?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tenant_memberships_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "tenant_memberships_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      tenant_settings: {
        Row: {
          default_language: string;
          echo_handover_enabled: boolean;
          message_retention_months: number | null;
          meta_billing_mode: string;
          tenant_id: string;
          timezone: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          default_language?: string;
          echo_handover_enabled?: boolean;
          message_retention_months?: number | null;
          meta_billing_mode?: string;
          tenant_id: string;
          timezone?: string;
          updated_at?: string;
        };
        Update: {
          default_language?: string;
          echo_handover_enabled?: boolean;
          message_retention_months?: number | null;
          meta_billing_mode?: string;
          tenant_id?: string;
          timezone?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "tenant_settings_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: true;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      tenants: {
        Row: {
          created_at: string;
          created_by: string | null;
          data_region: string;
          deletion_requested_at: string | null;
          deletion_requested_by: string | null;
          deletion_scheduled_for: string | null;
          id: string;
          name: string;
          slug: string;
          status: Database["public"]["Enums"]["tenant_status"];
          status_before_deletion: Database["public"]["Enums"]["tenant_status"] | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          data_region?: string;
          deletion_requested_at?: string | null;
          deletion_requested_by?: string | null;
          deletion_scheduled_for?: string | null;
          id?: string;
          name: string;
          slug: string;
          status?: Database["public"]["Enums"]["tenant_status"];
          status_before_deletion?: Database["public"]["Enums"]["tenant_status"] | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          data_region?: string;
          deletion_requested_at?: string | null;
          deletion_requested_by?: string | null;
          deletion_scheduled_for?: string | null;
          id?: string;
          name?: string;
          slug?: string;
          status?: Database["public"]["Enums"]["tenant_status"];
          status_before_deletion?: Database["public"]["Enums"]["tenant_status"] | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      webhook_events: {
        Row: {
          account_id: string | null;
          attempts: number;
          body_sha256: string;
          connection_id: string | null;
          field: string;
          id: string;
          item_index: number;
          last_error: string | null;
          payload: NonNullable<Json>;
          phone_number_id: string | null;
          processed_at: string | null;
          received_at: string;
          status: string;
          tenant_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          account_id?: string | null;
          attempts?: number;
          body_sha256: string;
          connection_id?: string | null;
          field: string;
          id?: string;
          item_index: number;
          last_error?: string | null;
          payload: NonNullable<Json>;
          phone_number_id?: string | null;
          processed_at?: string | null;
          received_at?: string;
          status?: string;
          tenant_id?: string | null;
        };
        Update: {
          account_id?: string | null;
          attempts?: number;
          body_sha256?: string;
          connection_id?: string | null;
          field?: string;
          id?: string;
          item_index?: number;
          last_error?: string | null;
          payload?: NonNullable<Json>;
          phone_number_id?: string | null;
          processed_at?: string | null;
          received_at?: string;
          status?: string;
          tenant_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "webhook_events_connection_id_fkey";
            columns: ["connection_id"];
            isOneToOne: false;
            referencedRelation: "whatsapp_connections";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "webhook_events_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      whatsapp_connection_consents: {
        Row: {
          created_at: string;
          disclosure_version: string;
          id: string;
          ownership_confirmed: boolean;
          provider: string;
          risk_acknowledged: boolean;
          tenant_id: string;
          user_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          disclosure_version: string;
          id?: string;
          ownership_confirmed: boolean;
          provider: string;
          risk_acknowledged: boolean;
          tenant_id: string;
          user_id?: string | null;
        };
        Update: {
          created_at?: string;
          disclosure_version?: string;
          id?: string;
          ownership_confirmed?: boolean;
          provider?: string;
          risk_acknowledged?: boolean;
          tenant_id?: string;
          user_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "whatsapp_connection_consents_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      whatsapp_connection_events: {
        Row: {
          actor_user_id: string | null;
          connection_id: string;
          created_at: string;
          from_state: string | null;
          id: string;
          kind: string;
          reason: string | null;
          tenant_id: string;
          to_state: string | null;
        };
        ComputedFields: never;
        Insert: {
          actor_user_id?: string | null;
          connection_id: string;
          created_at?: string;
          from_state?: string | null;
          id?: string;
          kind: string;
          reason?: string | null;
          tenant_id: string;
          to_state?: string | null;
        };
        Update: {
          actor_user_id?: string | null;
          connection_id?: string;
          created_at?: string;
          from_state?: string | null;
          id?: string;
          kind?: string;
          reason?: string | null;
          tenant_id?: string;
          to_state?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "whatsapp_connection_events_tenant_id_connection_id_fkey";
            columns: ["tenant_id", "connection_id"];
            isOneToOne: false;
            referencedRelation: "whatsapp_connections";
            referencedColumns: ["tenant_id", "id"];
          },
        ];
      };
      whatsapp_connections: {
        Row: {
          automation_enabled: boolean;
          baileys_phone: string | null;
          baileys_state: string | null;
          business_id: string | null;
          connected_at: string | null;
          consent_id: string | null;
          contacts_sync_status: string;
          created_at: string;
          created_by: string | null;
          disconnected_at: string | null;
          display_phone_number: string | null;
          history_progress: number | null;
          history_sync_status: string;
          id: string;
          is_mock: boolean;
          is_on_biz_app: boolean | null;
          last_error_code: string | null;
          last_error_message: string | null;
          last_webhook_at: string | null;
          messaging_account_id: string | null;
          phone_number_id: string | null;
          platform_type: string | null;
          provider: string;
          status: Database["public"]["Enums"]["whatsapp_connection_status"];
          status_reason: string | null;
          subscribed_at: string | null;
          sync_deadline_at: string | null;
          tenant_id: string;
          updated_at: string;
          verified_name: string | null;
          waac_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          automation_enabled?: boolean;
          baileys_phone?: string | null;
          baileys_state?: string | null;
          business_id?: string | null;
          connected_at?: string | null;
          consent_id?: string | null;
          contacts_sync_status?: string;
          created_at?: string;
          created_by?: string | null;
          disconnected_at?: string | null;
          display_phone_number?: string | null;
          history_progress?: number | null;
          history_sync_status?: string;
          id?: string;
          is_mock?: boolean;
          is_on_biz_app?: boolean | null;
          last_error_code?: string | null;
          last_error_message?: string | null;
          last_webhook_at?: string | null;
          messaging_account_id?: string | null;
          phone_number_id?: string | null;
          platform_type?: string | null;
          provider?: string;
          status?: Database["public"]["Enums"]["whatsapp_connection_status"];
          status_reason?: string | null;
          subscribed_at?: string | null;
          sync_deadline_at?: string | null;
          tenant_id: string;
          updated_at?: string;
          verified_name?: string | null;
          waac_id?: string | null;
        };
        Update: {
          automation_enabled?: boolean;
          baileys_phone?: string | null;
          baileys_state?: string | null;
          business_id?: string | null;
          connected_at?: string | null;
          consent_id?: string | null;
          contacts_sync_status?: string;
          created_at?: string;
          created_by?: string | null;
          disconnected_at?: string | null;
          display_phone_number?: string | null;
          history_progress?: number | null;
          history_sync_status?: string;
          id?: string;
          is_mock?: boolean;
          is_on_biz_app?: boolean | null;
          last_error_code?: string | null;
          last_error_message?: string | null;
          last_webhook_at?: string | null;
          messaging_account_id?: string | null;
          phone_number_id?: string | null;
          platform_type?: string | null;
          provider?: string;
          status?: Database["public"]["Enums"]["whatsapp_connection_status"];
          status_reason?: string | null;
          subscribed_at?: string | null;
          sync_deadline_at?: string | null;
          tenant_id?: string;
          updated_at?: string;
          verified_name?: string | null;
          waac_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "whatsapp_connections_consent_fk";
            columns: ["tenant_id", "consent_id"];
            isOneToOne: false;
            referencedRelation: "whatsapp_connection_consents";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "whatsapp_connections_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
      whatsapp_templates: {
        Row: {
          body: string;
          category: string;
          connection_id: string;
          created_at: string;
          id: string;
          language: string;
          meta_template_id: string | null;
          name: string;
          param_count: number;
          status: string;
          supported: boolean;
          synced_at: string;
          tenant_id: string;
        };
        ComputedFields: never;
        Insert: {
          body?: string;
          category: string;
          connection_id: string;
          created_at?: string;
          id?: string;
          language: string;
          meta_template_id?: string | null;
          name: string;
          param_count?: number;
          status: string;
          supported?: boolean;
          synced_at?: string;
          tenant_id: string;
        };
        Update: {
          body?: string;
          category?: string;
          connection_id?: string;
          created_at?: string;
          id?: string;
          language?: string;
          meta_template_id?: string | null;
          name?: string;
          param_count?: number;
          status?: string;
          supported?: boolean;
          synced_at?: string;
          tenant_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "whatsapp_templates_tenant_id_connection_id_fkey";
            columns: ["tenant_id", "connection_id"];
            isOneToOne: false;
            referencedRelation: "whatsapp_connections";
            referencedColumns: ["tenant_id", "id"];
          },
          {
            foreignKeyName: "whatsapp_templates_tenant_id_fkey";
            columns: ["tenant_id"];
            isOneToOne: false;
            referencedRelation: "tenants";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      accept_invitation: { Args: { p_token: string }; Returns: Json };
      add_internal_note: { Args: { p_body: string; p_conversation: string }; Returns: string };
      add_product_image: {
        Args: { p_alt: string; p_path: string; p_product: string; p_tenant: string };
        Returns: string;
      };
      adjust_stock: {
        Args: {
          p_inventory: string;
          p_kind: string;
          p_quantity: number;
          p_reason: string;
          p_tenant: string;
        };
        Returns: number;
      };
      admin_ai_behavior_restore: { Args: { p_target: number; p_version: number }; Returns: number };
      admin_ai_behavior_save: {
        Args: { p_config: Json; p_reset?: boolean; p_version: number };
        Returns: number;
      };
      admin_ai_instruction_delete: { Args: { p_id: string; p_version: number }; Returns: number };
      admin_ai_instruction_save: {
        Args: { p_data: Json; p_id: string; p_version: number };
        Returns: string;
      };
      admin_ai_instruction_set_enabled: {
        Args: { p_enabled: boolean; p_id: string; p_version: number };
        Returns: number;
      };
      admin_audit_search: {
        Args: {
          p_actor_type?: string;
          p_before_at?: string;
          p_before_id?: string;
          p_from?: string;
          p_limit?: number;
          p_module?: string;
          p_query?: string;
          p_tenant?: string;
          p_to?: string;
        };
        Returns: {
          action: string;
          actor_email: string;
          actor_role: string;
          actor_type: string;
          actor_user_id: string;
          created_at: string;
          id: string;
          metadata: Json;
          target_id: string;
          target_type: string;
          tenant_id: string;
          tenant_name: string;
        }[];
      };
      admin_business_overview: { Args: { p_tenant: string }; Returns: Json };
      admin_businesses: {
        Args: {
          p_limit?: number;
          p_offset?: number;
          p_search?: string;
          p_status?: string;
          p_whatsapp?: string;
        };
        Returns: {
          business_category: string;
          contact_email: string;
          contact_phone: string;
          created_at: string;
          customers: number;
          deletion_scheduled_for: string;
          id: string;
          name: string;
          open_orders: number;
          orders: number;
          owner_count: number;
          owner_email: string;
          owner_name: string;
          products: number;
          slug: string;
          status: string;
          total_count: number;
          whatsapp_error: string;
          whatsapp_number: string;
          whatsapp_provider: string;
          whatsapp_status: string;
        }[];
      };
      admin_create_invoice: {
        Args: {
          p_amount_minor: number;
          p_currency: string;
          p_description: string;
          p_due_at: string;
          p_period_end: string;
          p_period_start: string;
          p_plan: string;
          p_tenant: string;
        };
        Returns: string;
      };
      admin_delete_workspace: {
        Args: { p_confirm: string; p_immediate?: boolean; p_reason: string; p_tenant: string };
        Returns: string;
      };
      admin_end_management: { Args: { p_tenant: string }; Returns: undefined };
      admin_grant_support_access: {
        Args: { p_admin_user: string; p_hours: number; p_reason: string; p_tenant: string };
        Returns: string;
      };
      admin_overview: { Args: Record<PropertyKey, never>; Returns: Json };
      admin_record_manual_payment: {
        Args: {
          p_amount_minor: number;
          p_currency: string;
          p_invoice: string;
          p_note: string;
          p_reference: string;
          p_request_key: string;
        };
        Returns: string;
      };
      admin_revoke_support_access: { Args: { p_grant: string }; Returns: undefined };
      admin_save_plan: {
        Args: {
          p_billing_interval: string;
          p_currency: string;
          p_description: string;
          p_id: string;
          p_is_active: boolean;
          p_is_public: boolean;
          p_max_ai_replies_month: number;
          p_max_ai_tokens_month: number;
          p_max_knowledge_sources: number;
          p_max_seats: number;
          p_max_storage_mb: number;
          p_name: string;
          p_position: number;
          p_price_minor: number;
          p_trial_days: number;
        };
        Returns: undefined;
      };
      admin_set_tenant_status: {
        Args: { p_reason: string; p_status: string; p_tenant: string };
        Returns: undefined;
      };
      admin_start_management: {
        Args: { p_hours?: number; p_reason: string; p_tenant: string };
        Returns: string;
      };
      admin_tenant_detail: { Args: { p_month?: string; p_tenant: string }; Returns: Json };
      admin_tenants: {
        Args: Record<PropertyKey, never>;
        Returns: {
          ai_cost_usd_month: number;
          ai_replies_month: number;
          connection_error: string;
          connection_is_mock: boolean;
          connection_status: string;
          created_at: string;
          id: string;
          last_webhook_at: string;
          members: number;
          name: string;
          open_invoices: number;
          plan_id: string;
          plan_name: string;
          service_state: string;
          slug: string;
          status: string;
          subscription_state: string;
          wa_outbound_month: number;
        }[];
      };
      admin_update_subscription: {
        Args: {
          p_cancel_at_period_end: boolean;
          p_current_period_end: string;
          p_plan: string;
          p_reason: string;
          p_status: string;
          p_tenant: string;
          p_trial_ends_at: string;
        };
        Returns: undefined;
      };
      admin_usage_report: {
        Args: { p_month: string };
        Returns: {
          name: string;
          plan_id: string;
          slug: string;
          tenant_id: string;
          usage: Json;
        }[];
      };
      admin_void_invoice: { Args: { p_invoice: string; p_reason: string }; Returns: undefined };
      admin_webhook_event_payload: { Args: { p_event: string }; Returns: Json };
      admin_webhook_events: {
        Args: { p_limit?: number; p_status: string; p_tenant: string };
        Returns: {
          attempts: number;
          field: string;
          id: string;
          last_error: string;
          payload_bytes: number;
          phone_number_id: string;
          processed_at: string;
          received_at: string;
          status: string;
          tenant_id: string;
          tenant_slug: string;
        }[];
      };
      ai_usage_summary: {
        Args: { p_tenant: string };
        Returns: {
          cost_usd: number;
          outcomes: Json;
          period_start: string;
          replies: number;
          tokens: number;
        }[];
      };
      assign_conversation: { Args: { p_conversation: string; p_user: string }; Returns: undefined };
      begin_whatsapp_connection: {
        Args: {
          p_business_id: string;
          p_is_mock?: boolean;
          p_messaging_account_id: string;
          p_phone_number_id: string;
          p_state: string;
          p_tenant: string;
        };
        Returns: string;
      };
      billing_overview: { Args: { p_month?: string; p_tenant: string }; Returns: Json };
      cancel_follow_up: { Args: { p_id: string }; Returns: undefined };
      cancel_workspace_deletion: { Args: { p_tenant: string }; Returns: undefined };
      create_faq_source: {
        Args: { p_answer: string; p_question: string; p_tenant: string };
        Returns: string;
      };
      create_file_source: {
        Args: {
          p_file_kind: string;
          p_file_name: string;
          p_file_size: number;
          p_object_path: string;
          p_sha256: string;
          p_tenant: string;
          p_title: string;
        };
        Returns: string;
      };
      create_invitation: {
        Args: {
          p_email: string;
          p_role: Database["public"]["Enums"]["tenant_role"];
          p_tenant: string;
        };
        Returns: Json;
      };
      create_manual_order: {
        Args: {
          p_address: Json;
          p_customer: Json;
          p_discount: number;
          p_idempotency_key: string;
          p_items: Json;
          p_note: string;
          p_payment_method: string;
          p_tenant: string;
          p_zone: string;
        };
        Returns: string;
      };
      create_tenant: { Args: { p_name: string; p_slug: string }; Returns: Json };
      create_text_source: {
        Args: { p_body: string; p_tenant: string; p_title: string };
        Returns: string;
      };
      create_url_source: {
        Args: { p_max_pages: number; p_tenant: string; p_title?: string; p_url: string };
        Returns: string;
      };
      customer_list: {
        Args: { p_limit: number; p_search: string; p_tenant: string };
        Returns: {
          created_at: string;
          email: string;
          from_whatsapp: boolean;
          id: string;
          last_order_at: string;
          name: string;
          orders: number;
          phone_e164: string;
          spent: number;
        }[];
      };
      delete_delivery_zone: { Args: { p_tenant: string; p_zone: string }; Returns: undefined };
      delete_keyword_rule: { Args: { p_rule: string }; Returns: undefined };
      delete_knowledge_source: { Args: { p_source: string }; Returns: string };
      delete_product: { Args: { p_product: string; p_tenant: string }; Returns: string[] };
      delete_product_category: {
        Args: { p_category: string; p_tenant: string };
        Returns: undefined;
      };
      discard_knowledge_upload: {
        Args: { p_object_path: string; p_tenant: string };
        Returns: undefined;
      };
      disconnect_baileys: { Args: { p_tenant: string }; Returns: string };
      disconnect_whatsapp: { Args: { p_tenant: string }; Returns: string };
      erase_contact: { Args: { p_contact: string; p_tenant: string }; Returns: undefined };
      get_invitation: { Args: { p_token: string }; Returns: Json };
      issue_order_invoice: { Args: { p_order: string; p_tenant: string }; Returns: string };
      mark_contact_opted_out: { Args: { p_contact: string; p_note: string }; Returns: undefined };
      mark_conversation_read: { Args: { p_conversation: string }; Returns: undefined };
      my_workspace_access: {
        Args: { p_tenant: string };
        Returns: {
          expires_at: string;
          grant_id: string;
          role: Database["public"]["Enums"]["tenant_role"];
          via: string;
        }[];
      };
      record_export_download: { Args: { p_export: string }; Returns: string };
      record_follow_up_consent: {
        Args: { p_contact: string; p_granted: boolean; p_note: string };
        Returns: undefined;
      };
      record_order_payment: {
        Args: {
          p_amount: number;
          p_method: string;
          p_note?: string;
          p_order: string;
          p_tenant: string;
        };
        Returns: string;
      };
      record_order_refund: {
        Args: {
          p_amount: number;
          p_method: string;
          p_order: string;
          p_reason: string;
          p_tenant: string;
        };
        Returns: string;
      };
      record_order_return: {
        Args: {
          p_items: Json;
          p_order: string;
          p_reason: string;
          p_restock: boolean;
          p_tenant: string;
        };
        Returns: string;
      };
      reindex_knowledge_source: { Args: { p_source: string }; Returns: number };
      remove_member: { Args: { p_tenant: string; p_user: string }; Returns: undefined };
      remove_owner_notification_number: { Args: { p_tenant: string }; Returns: undefined };
      remove_product_image: { Args: { p_image: string; p_tenant: string }; Returns: string };
      request_data_export: { Args: { p_tenant: string }; Returns: string };
      request_workspace_deletion: {
        Args: { p_confirm: string; p_tenant: string };
        Returns: string;
      };
      resume_ai: { Args: { p_conversation: string }; Returns: number };
      retry_owner_notification: {
        Args: { p_notification: string; p_tenant: string };
        Returns: string;
      };
      revoke_invitation: { Args: { p_invitation: string }; Returns: undefined };
      sales_report: { Args: { p_from: string; p_tenant: string; p_to: string }; Returns: Json };
      save_business_profile: { Args: { p_data: Json; p_tenant: string }; Returns: undefined };
      save_customer: {
        Args: { p_customer: string; p_data: Json; p_tenant: string };
        Returns: undefined;
      };
      save_delivery_zone: {
        Args: { p_data: Json; p_tenant: string; p_zone: string };
        Returns: string;
      };
      save_keyword_rule: {
        Args: {
          p_action: string;
          p_enabled: boolean;
          p_id: string;
          p_keywords: string[];
          p_name: string;
          p_position: number;
          p_reply: string;
          p_tenant: string;
        };
        Returns: string;
      };
      save_owner_notification_settings: {
        Args: {
          p_conversation_summary: boolean;
          p_customer_details: boolean;
          p_enabled: boolean;
          p_human_handover: boolean;
          p_last_customer_message: boolean;
          p_tenant: string;
          p_urgent: boolean;
        };
        Returns: undefined;
      };
      save_owner_order_notification_settings: {
        Args: { p_new_orders: boolean; p_status_changes: boolean; p_tenant: string };
        Returns: undefined;
      };
      save_product: {
        Args: { p_data: Json; p_product: string; p_tenant: string };
        Returns: string;
      };
      save_product_category: {
        Args: { p_category: string; p_name: string; p_tenant: string };
        Returns: string;
      };
      save_product_variant: {
        Args: { p_data: Json; p_product: string; p_tenant: string; p_variant: string };
        Returns: string;
      };
      save_store_settings: { Args: { p_data: Json; p_tenant: string }; Returns: undefined };
      schedule_follow_up: {
        Args: {
          p_body: string;
          p_cancel_on_reply: boolean;
          p_conversation: string;
          p_params: string[];
          p_request_key: string;
          p_send_at: string;
          p_template: string;
        };
        Returns: string;
      };
      search_conversations: {
        Args: { p_limit?: number; p_query: string; p_tenant: string };
        Returns: string[];
      };
      send_owner_test_notification: { Args: { p_tenant: string }; Returns: string };
      send_text_message: { Args: { p_body: string; p_conversation: string }; Returns: string };
      set_assistant_assist: {
        Args: { p_enabled: boolean; p_idle_minutes: number; p_tenant: string };
        Returns: undefined;
      };
      set_assistant_orders: { Args: { p_enabled: boolean; p_tenant: string }; Returns: undefined };
      set_baileys_automation: { Args: { p_enabled: boolean; p_tenant: string }; Returns: boolean };
      set_conversation_status: {
        Args: { p_conversation: string; p_status: string };
        Returns: undefined;
      };
      set_customer_order_messages: {
        Args: { p_enabled: boolean; p_tenant: string };
        Returns: undefined;
      };
      set_message_retention: { Args: { p_months: number; p_tenant: string }; Returns: undefined };
      set_order_internal_note: {
        Args: { p_note: string; p_order: string; p_tenant: string };
        Returns: undefined;
      };
      set_order_status: {
        Args: { p_order: string; p_reason?: string; p_status: string; p_tenant: string };
        Returns: string;
      };
      set_owner_notification_number: {
        Args: { p_consent: boolean; p_phone: string; p_tenant: string };
        Returns: string;
      };
      set_subscription_cancellation: {
        Args: { p_cancel: boolean; p_tenant: string };
        Returns: undefined;
      };
      start_baileys_connection: {
        Args: {
          p_disclosure_version: string;
          p_ownership_confirmed: boolean;
          p_risk_acknowledged: boolean;
          p_tenant: string;
        };
        Returns: string;
      };
      start_whatsapp_signup: { Args: { p_tenant: string }; Returns: string };
      store_catalog: { Args: { p_slug: string }; Returns: Json };
      store_checkout: {
        Args: {
          p_address: Json;
          p_customer: Json;
          p_items: Json;
          p_key: string;
          p_note: string;
          p_slug: string;
          p_zone: string;
        };
        Returns: Json;
      };
      store_quote: { Args: { p_items: Json; p_slug: string; p_zone: string }; Returns: Json };
      store_track: { Args: { p_slug: string; p_token: string }; Returns: Json };
      take_over_conversation: { Args: { p_conversation: string }; Returns: number };
      transfer_ownership: { Args: { p_new_owner: string; p_tenant: string }; Returns: undefined };
      update_assistant_configuration: {
        Args: {
          p_business_description: string;
          p_display_name: string;
          p_enabled: boolean;
          p_fixed_language: string;
          p_handover_message: string;
          p_reply_language_mode: string;
          p_send_handover_message: boolean;
          p_tenant: string;
          p_tenant_instructions: string;
          p_tone: string;
          p_weak_context_action: string;
        };
        Returns: undefined;
      };
      update_automation_settings: {
        Args: {
          p_ai_active_when: string;
          p_business_hours: Json;
          p_closures: string[];
          p_enabled: boolean;
          p_followups_enabled: boolean;
          p_out_of_hours_enabled: boolean;
          p_out_of_hours_message: string;
          p_tenant: string;
          p_welcome_enabled: boolean;
          p_welcome_message: string;
        };
        Returns: undefined;
      };
      update_faq_source: {
        Args: { p_answer: string; p_question: string; p_source: string };
        Returns: string;
      };
      update_lead_capture: {
        Args: {
          p_ask_consent: boolean;
          p_done_message: string;
          p_enabled: boolean;
          p_fields: Json;
          p_intro: string;
          p_tenant: string;
        };
        Returns: undefined;
      };
      update_lead_status: { Args: { p_lead: string; p_status: string }; Returns: undefined };
      update_member_role: {
        Args: {
          p_role: Database["public"]["Enums"]["tenant_role"];
          p_tenant: string;
          p_user: string;
        };
        Returns: undefined;
      };
      update_order_details: {
        Args: { p_data: Json; p_order: string; p_tenant: string };
        Returns: number;
      };
      update_order_items: {
        Args: { p_add: Json; p_changes: Json; p_order: string; p_tenant: string };
        Returns: number;
      };
      update_tenant_settings: {
        Args: {
          p_default_language: string;
          p_echo_handover: boolean;
          p_name: string;
          p_tenant: string;
          p_timezone: string;
        };
        Returns: Json;
      };
      update_text_source: {
        Args: { p_body: string; p_source: string; p_title: string };
        Returns: string;
      };
      verify_owner_notification_number: {
        Args: { p_code: string; p_tenant: string };
        Returns: boolean;
      };
      workspace_allowance: { Args: Record<PropertyKey, never>; Returns: string };
      workspace_service: { Args: { p_tenant: string }; Returns: Json };
    };
    Enums: {
      platform_role: "platform_admin" | "platform_support";
      tenant_role: "owner" | "admin" | "supervisor" | "agent" | "viewer";
      tenant_status: "active" | "suspended" | "deleting";
      whatsapp_connection_status:
        | "onboarding"
        | "action_required"
        | "connected"
        | "disconnected"
        | "permission_issue"
        | "unsupported";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema["Enums"] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema["CompositeTypes"] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      platform_role: ["platform_admin", "platform_support"],
      tenant_role: ["owner", "admin", "supervisor", "agent", "viewer"],
      tenant_status: ["active", "suspended", "deleting"],
      whatsapp_connection_status: [
        "onboarding",
        "action_required",
        "connected",
        "disconnected",
        "permission_issue",
        "unsupported",
      ],
    },
  },
} as const;
