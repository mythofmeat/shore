Feature: Thread titles
  A thread's title is the name that lists show for it. The command line calls it
  the label. The user can type one, or have the thread's model write one from
  what was said.

  Background:
    Given the character "ada"

  Rule: A thread that the web client, a reminder or the character starts gets a title from its first exchange

    Scenario: The user starts a thread in the web client
      When the user starts a new thread in the web client with "Can we plan the lamp trip?"
      Then the thread is shown as "New thread" until ada's first reply is complete
      And then it gets a title that its model wrote from the message and the reply

    Scenario Outline: Threads that Shore or the character starts
      When <a thread is started>
      Then the thread gets a title once ada has written in it

      Examples:
        | a thread is started                              |
        | a reminder wakes ada in a new thread             |
        | ada starts a thread with "shore self thread new" |

    Scenario: A thread made on the command line
      When the user runs "shore thread new garden" and sends a first message in the thread
      Then the thread gets no title, and lists show it as "garden"

    Scenario: The title stays as it is
      Given "Garden" got its title from its first exchange
      When the user sends more messages in it, or has the first reply written again
      Then the title is still "Garden"

    Scenario: The first reply fails
      Given the user started a new thread, and the reply to its first message failed
      When a later reply in the thread is complete
      Then the thread gets a title from the start of the conversation

    Scenario: A title is short
      When the model writes a title of more than 60 characters
      Then the title is cut after the last whole word that fits, and ends in an ellipsis

  Rule: A thread gets a title even when the model can't write one

    Scenario Outline: The model gives no title
      Given the user started a new thread with "one two three four five six seven"
      When <the model gives none>
      Then the title is the first six words of the message, with an ellipsis after them

      Examples:
        | the model gives none               |
        | the request for a title fails      |
        | the model refuses to write a title |
        | the model answers with nothing     |

    Scenario: A wake that said nothing is named after its reminder
      Given a reminder with the note "Water the beans" woke ada in a new thread
      When ada ends the wake without writing anything
      Then the title is "Water the beans"

  Rule: What the user typed is only replaced when the user asks for it

    Scenario: The user names the thread
      Given ada has a thread with the ID "garden"
      When the user runs "shore thread set garden --label 'Beans and squash'"
      Then the thread's title is "Beans and squash"
      And its ID is still "garden"

    Scenario: The thread was given a title when it was made
      Given the user ran "shore thread new garden --label 'The garden'"
      When ada's first reply in the thread is complete
      Then the title is still "The garden"

    Scenario: The user asks for a new title
      Given ada has a thread with the ID "garden", which the user named "Beans"
      When the user runs "shore thread set garden --auto-label"
      Then the title is one that the model wrote from the latest part of the thread

    Scenario Outline: A new title can't be written
      Given ada has a thread with the ID "garden", which the user named "Beans"
      When the user asks for a new title, and <problem>
      Then Shore says why there is no new title
      And the title is still "Beans"

      Examples:
        | problem                        |
        | nothing was said in the thread |
        | the model refuses              |
        | the provider can't be reached  |

    Scenario: The title is taken away
      Given ada has a thread with the ID "garden", which the user named "Beans"
      When the user runs "shore thread set garden --no-label"
      Then lists show the thread as "garden"
